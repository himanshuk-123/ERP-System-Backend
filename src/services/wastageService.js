const Decimal = require('decimal.js');
const { getDb, table, insertOne } = require('../config/db');
const { AppError } = require('../utils/errors');
const { parsePositiveInt, parseNonEmptyString, parseDecimal } = require('../utils/validation');
const { todayLocal } = require('../utils/dates');
const productRepo = require('../repositories/productRepository');
const ledgerRepo = require('../repositories/ledgerRepository');
const sequenceRepo = require('../repositories/documentSequenceRepository');
const { consumeStock, receiveStock, d4 } = require('./stockService');

function assertQtyAllowed(product, qtyDec) {
  if (!product.allow_decimal_qty && !qtyDec.isInteger()) {
    throw new AppError(
      `"${product.name}" (${product.unit_type}) requires whole-number quantities`,
      400,
      'FRACTIONAL_QTY_NOT_ALLOWED'
    );
  }
}

class WastageService {
  async listWastage(storeId) {
    return ledgerRepo.listWastage(storeId);
  }

  /**
   * Writes off spoiled / damaged stock (expired lots first) at its actual lot cost.
   */
  async recordWastage({ storeId, productId, qty, reason }, db = getDb()) {
    const validProductId = parsePositiveInt(productId, 'productId');
    const qtyDec = parseDecimal(qty, 'qty', { gtZero: true });
    const cleanReason = parseNonEmptyString(reason || 'Perished / Damaged', 'reason').slice(0, 250);
    const today = todayLocal();

    return db.transaction(async (trx) => {
      const product = await productRepo.findByIdForUpdate(storeId, validProductId, trx);
      if (!product) throw new AppError('Product not found', 404, 'PRODUCT_NOT_FOUND');
      assertQtyAllowed(product, qtyDec);

      if (new Decimal(product.stock_qty).lt(qtyDec)) {
        throw new AppError(
          `Cannot write off ${qtyDec.toFixed(2)}; only ${new Decimal(product.stock_qty).toFixed(2)} ${
            product.unit_type
          } in stock`,
          409,
          'INSUFFICIENT_STOCK'
        );
      }

      const accounts = await ledgerRepo.requireAccounts(storeId, ['5200', '1300'], trx);
      const { consumed, costTotal, newStock } = await consumeStock(
        { storeId, product, qty: qtyDec, asOf: today, allowExpired: true },
        trx
      );

      const movement = await ledgerRepo.recordMovement(
        {
          store_id: storeId,
          product_id: product.id,
          lot_id: consumed.length === 1 ? consumed[0].lotId : null,
          movement_type: 'WASTAGE_OUT',
          reference_type: 'WASTAGE',
          reference_id: product.id,
          qty_delta: d4(qtyDec.neg()),
          balance_after: newStock,
          notes: cleanReason,
        },
        trx
      );

      await ledgerRepo.postJournalEntry(
        {
          storeId,
          entryDate: today,
          referenceType: 'WASTAGE',
          referenceId: movement.id,
          narration: `Wastage (${product.name}): ${cleanReason}`,
          lines: [
            { accountId: accounts['5200'].id, debit: costTotal, credit: 0 },
            { accountId: accounts['1300'].id, debit: 0, credit: costTotal },
          ],
        },
        trx
      );

      return { movement, productName: product.name, newStock, lossAmount: costTotal };
    });
  }

  /**
   * Physical stock count. countedQty is what is actually on the shelf.
   * Shortfall: taken out lot by lot (expired first) at lot cost.
   * Excess: added to a lot (lotCode or an automatic one) at unitCost / product cost.
   * Posts Inventory against 5300 Inventory Count Adjustments.
   */
  async adjustStock(payload, db = getDb()) {
    const { storeId } = payload;
    const validProductId = parsePositiveInt(payload.productId, 'productId');
    const counted = parseDecimal(payload.countedQty, 'countedQty', { min: 0 });
    const reason = parseNonEmptyString(payload.reason || 'Physical stock count', 'reason').slice(0, 250);
    const today = todayLocal();

    return db.transaction(async (trx) => {
      const product = await productRepo.findByIdForUpdate(storeId, validProductId, trx);
      if (!product) throw new AppError('Product not found', 404, 'PRODUCT_NOT_FOUND');
      assertQtyAllowed(product, counted);

      const systemQty = new Decimal(product.stock_qty);
      const diff = counted.minus(systemQty);
      if (diff.isZero()) {
        throw new AppError('Counted quantity matches system stock; nothing to adjust', 400, 'NO_DIFFERENCE');
      }

      const accounts = await ledgerRepo.requireAccounts(storeId, ['5300', '1300'], trx);
      const docNo = await sequenceRepo.next(storeId, 'ADJUSTMENT', today, trx);

      let value;
      let lotId = null;
      let newStock;
      if (diff.lt(0)) {
        const res = await consumeStock(
          { storeId, product, qty: diff.abs(), asOf: today, allowExpired: true },
          trx
        );
        value = res.costTotal;
        newStock = res.newStock;
        lotId = res.consumed.length === 1 ? res.consumed[0].lotId : null;
      } else {
        const unitCost = parseDecimal(payload.unitCost ?? product.cost_price, 'unitCost', { min: 0 });
        const res = await receiveStock(
          {
            storeId,
            product,
            qty: diff,
            costPrice: unitCost,
            lotCode: payload.lotCode ? String(payload.lotCode).trim().slice(0, 64) : docNo,
            expiryDate: payload.expiryDate || null,
          },
          trx
        );
        value = d4(diff.mul(unitCost));
        newStock = res.newStock;
        lotId = res.lot.id;
      }

      const adjustment = await insertOne(trx, 'stock_adjustments', {
        store_id: storeId,
        product_id: product.id,
        doc_no: docNo,
        adjustment_date: today,
        system_qty: d4(systemQty),
        counted_qty: d4(counted),
        diff_qty: d4(diff),
        value,
        reason,
        created_by: payload.userId || null,
      });

      await ledgerRepo.recordMovement(
        {
          store_id: storeId,
          product_id: product.id,
          lot_id: lotId,
          movement_type: 'ADJUSTMENT',
          reference_type: 'STOCK_ADJUSTMENT',
          reference_id: adjustment.id,
          qty_delta: d4(diff),
          balance_after: newStock,
          notes: `${docNo}: ${reason}`,
        },
        trx
      );

      const shortfall = diff.lt(0);
      await ledgerRepo.postJournalEntry(
        {
          storeId,
          entryDate: today,
          referenceType: 'STOCK_ADJUSTMENT',
          referenceId: adjustment.id,
          narration: `Stock count ${docNo} (${product.name}): ${reason}`,
          lines: [
            { accountId: accounts[shortfall ? '5300' : '1300'].id, debit: value, credit: 0 },
            { accountId: accounts[shortfall ? '1300' : '5300'].id, debit: 0, credit: value },
          ],
        },
        trx
      );

      return { ...adjustment, product_name: product.name, new_stock: newStock };
    });
  }

  async listAdjustments(storeId, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'stock_adjustments as sa')
      .join('products as p', 'p.id', 'sa.product_id')
      .select('sa.*', 'p.name as product_name', 'p.unit_type')
      .where('sa.store_id', storeId)
      .orderBy('sa.id', 'desc');
  }
}

module.exports = new WastageService();
