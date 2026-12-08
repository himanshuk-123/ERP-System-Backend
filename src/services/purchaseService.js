const Decimal = require('decimal.js');
const { getDb } = require('../config/db');
const { AppError } = require('../utils/errors');
const {
  parsePositiveInt,
  parseNonEmptyString,
  parseIsoDate,
  parseDecimal,
} = require('../utils/validation');
const { todayLocal } = require('../utils/dates');
const productRepo = require('../repositories/productRepository');
const partyRepo = require('../repositories/partyRepository');
const purchaseRepo = require('../repositories/purchaseRepository');
const ledgerRepo = require('../repositories/ledgerRepository');
const sequenceRepo = require('../repositories/documentSequenceRepository');
const { calculatePurchaseLine } = require('./pricingService');
const { receiveStock, d4 } = require('./stockService');

function proportional(total, lineQty, alreadyReturned, qty) {
  const t = new Decimal(total);
  const before = new Decimal(t.mul(alreadyReturned).div(lineQty).toFixed(4));
  const after = new Decimal(t.mul(new Decimal(alreadyReturned).plus(qty)).div(lineQty).toFixed(4));
  return after.minus(before);
}

class PurchaseService {
  async listPurchases(storeId) {
    return purchaseRepo.list(storeId);
  }

  async getPurchaseById(storeId, id) {
    const validId = parsePositiveInt(id, 'purchase id');
    const doc = await purchaseRepo.findById(storeId, validId);
    if (!doc) throw new AppError('Purchase not found', 404, 'NOT_FOUND');
    return doc;
  }

  /**
   * Supplier bill (always on credit: the supplier's payable balance goes up; record the
   * payment separately). Every line goes into a lot — the supplier's lot code when given,
   * otherwise an automatic one — so lot quantities always add up to stock.
   */
  async createPurchase(payload, db = getDb()) {
    const { storeId, supplierId, supplierBillNo, purchaseDate, items } = payload;

    const validSupplierId = parsePositiveInt(supplierId, 'supplierId');
    const cleanBillNo = parseNonEmptyString(supplierBillNo, 'supplierBillNo');
    const cleanDate = purchaseDate ? parseIsoDate(purchaseDate, 'purchaseDate') : todayLocal();
    if (cleanDate > todayLocal()) {
      throw new AppError('purchaseDate cannot be in the future', 400, 'INVALID_DATE');
    }

    if (!Array.isArray(items) || items.length === 0) {
      throw new AppError('Purchase must include at least one item', 400, 'EMPTY_ITEMS');
    }

    return db.transaction(async (trx) => {
      const supplier = await partyRepo.findByIdForUpdate(storeId, validSupplierId, trx);
      if (!supplier || (supplier.type !== 'SUPPLIER' && supplier.type !== 'BOTH')) {
        throw new AppError('Valid supplier not found', 404, 'SUPPLIER_NOT_FOUND');
      }

      let subtotal = new Decimal(0);
      let taxTotal = new Decimal(0);
      let grandTotal = new Decimal(0);
      const prepared = [];

      for (const item of items) {
        const productId = parsePositiveInt(item.productId, 'item.productId');
        const product = await productRepo.findByIdForUpdate(storeId, productId, trx);
        if (!product) {
          throw new AppError(`Product ${productId} not found`, 404, 'PRODUCT_NOT_FOUND');
        }

        const qtyDec = parseDecimal(item.qty, `qty for ${product.name}`, { gtZero: true });
        if (!product.allow_decimal_qty && !qtyDec.isInteger()) {
          throw new AppError(
            `"${product.name}" (${product.unit_type}) requires whole-number quantities`,
            400,
            'FRACTIONAL_QTY_NOT_ALLOWED'
          );
        }

        const costDec = parseDecimal(item.costPrice, `costPrice for ${product.name}`, { min: 0 });
        const gstRate = parseDecimal(
          item.gstRate !== undefined && item.gstRate !== null && item.gstRate !== ''
            ? item.gstRate
            : product.gst_rate,
          'gstRate',
          { min: 0, max: 100 }
        );
        const cleanLotCode = item.lotCode ? String(item.lotCode).trim().slice(0, 64) : null;
        const cleanExpiry = item.expiryDate ? parseIsoDate(item.expiryDate, 'expiryDate') : null;
        if (product.is_perishable && !cleanExpiry) {
          throw new AppError(
            `"${product.name}" is perishable: an expiry date is required`,
            400,
            'EXPIRY_REQUIRED'
          );
        }

        const amounts = calculatePurchaseLine({ qty: qtyDec, costPrice: costDec, gstRate });

        subtotal = subtotal.plus(amounts.taxableValue);
        taxTotal = taxTotal.plus(amounts.taxAmount);
        grandTotal = grandTotal.plus(amounts.lineTotal);

        prepared.push({
          productId: product.id,
          qtyDec,
          costDec,
          gstRate: Number(gstRate.toFixed(2)),
          cleanLotCode,
          cleanExpiry,
          amounts,
        });
      }

      const accounts = await ledgerRepo.requireAccounts(storeId, ['1300', '1400', '2100'], trx);

      const purchase = await purchaseRepo.createPurchase(
        {
          store_id: storeId,
          supplier_id: validSupplierId,
          supplier_bill_no: cleanBillNo,
          purchase_date: cleanDate,
          subtotal: d4(subtotal),
          tax_total: d4(taxTotal),
          grand_total: d4(grandTotal),
          status: 'POSTED',
          created_by: payload.userId || null,
        },
        trx
      );

      for (const line of prepared) {
        const product = await productRepo.findByIdForUpdate(storeId, line.productId, trx);
        const lotCode = line.cleanLotCode || `PUR-${purchase.id}`;
        const { lot, newStock } = await receiveStock(
          {
            storeId,
            product,
            qty: line.qtyDec,
            costPrice: line.costDec,
            lotCode,
            expiryDate: line.cleanExpiry,
            updateProductCost: true,
          },
          trx
        );

        await purchaseRepo.createItem(
          {
            purchase_id: purchase.id,
            product_id: product.id,
            lot_id: lot.id,
            qty: d4(line.qtyDec),
            cost_price: d4(line.costDec),
            gst_rate: line.gstRate,
            tax_amount: line.amounts.taxAmount,
            line_total: line.amounts.lineTotal,
          },
          trx
        );

        await ledgerRepo.recordMovement(
          {
            store_id: storeId,
            product_id: product.id,
            lot_id: lot.id,
            movement_type: 'PURCHASE_IN',
            reference_type: 'PURCHASE',
            reference_id: purchase.id,
            qty_delta: d4(line.qtyDec),
            balance_after: newStock,
            notes: `Supplier Bill ${cleanBillNo}`,
          },
          trx
        );
      }

      await partyRepo.adjustBalance(validSupplierId, 'payable_balance', d4(grandTotal), trx);

      await ledgerRepo.postJournalEntry(
        {
          storeId,
          entryDate: cleanDate,
          referenceType: 'PURCHASE',
          referenceId: purchase.id,
          narration: `Grocery Purchase ${cleanBillNo} from ${supplier.name}`,
          lines: [
            { accountId: accounts['1300'].id, debit: d4(subtotal), credit: 0 },
            { accountId: accounts['1400'].id, debit: d4(taxTotal), credit: 0 },
            { accountId: accounts['2100'].id, debit: 0, credit: d4(grandTotal) },
          ],
        },
        trx
      );

      return purchaseRepo.findById(storeId, purchase.id, trx);
    });
  }

  async listReturns(storeId, purchaseId = null) {
    return purchaseRepo.listReturns(storeId, purchaseId);
  }

  /**
   * Sends goods back to the supplier from the lot they arrived in.
   * items: [{ purchaseItemId, qty }] — omit to return everything still in stock from that bill.
   */
  async createReturn(payload, db = getDb()) {
    const { storeId } = payload;
    const purchaseId = parsePositiveInt(payload.purchaseId, 'purchase id');
    const reason = payload.reason ? String(payload.reason).trim().slice(0, 250) : null;
    const returnDate = todayLocal();

    return db.transaction(async (trx) => {
      const purchase = await purchaseRepo.findByIdForUpdate(storeId, purchaseId, trx);
      if (!purchase) throw new AppError('Purchase not found', 404, 'NOT_FOUND');

      const purchaseItems = await purchaseRepo.findItems(purchase.id, trx);
      const byId = new Map(purchaseItems.map((i) => [Number(i.id), i]));

      let requested;
      if (Array.isArray(payload.items) && payload.items.length > 0) {
        requested = payload.items.map((r) => {
          const purchaseItemId = parsePositiveInt(r.purchaseItemId, 'purchaseItemId');
          const item = byId.get(purchaseItemId);
          if (!item) throw new AppError(`Item ${purchaseItemId} is not on this purchase`, 404, 'NOT_FOUND');
          return { item, qty: parseDecimal(r.qty, 'qty', { gtZero: true }) };
        });
      } else {
        requested = purchaseItems
          .map((item) => ({ item, qty: new Decimal(item.qty).minus(item.returned_qty || 0) }))
          .filter((r) => r.qty.gt(0));
      }
      if (requested.length === 0) {
        throw new AppError('Nothing left to return on this purchase', 400, 'NOTHING_TO_RETURN');
      }

      const accounts = await ledgerRepo.requireAccounts(storeId, ['1300', '1400', '2100'], trx);
      const returnNo = await sequenceRepo.next(storeId, 'PURCHASE_RETURN', returnDate, trx);

      let grandTotal = new Decimal(0);
      let taxTotal = new Decimal(0);
      const lines = [];

      for (const { item, qty } of requested) {
        const lineQty = new Decimal(item.qty);
        const alreadyReturned = new Decimal(item.returned_qty || 0);
        if (alreadyReturned.plus(qty).gt(lineQty)) {
          throw new AppError(
            `Cannot return ${qty.toFixed(2)} of item ${item.id}: only ${lineQty
              .minus(alreadyReturned)
              .toFixed(2)} left on the purchase`,
            400,
            'RETURN_QTY_EXCEEDED'
          );
        }

        const product = await productRepo.findByIdForUpdate(storeId, item.product_id, trx);
        const lot = item.lot_id ? await productRepo.findLotById(storeId, item.lot_id, trx) : null;
        const available = lot ? new Decimal(lot.qty_available) : new Decimal(product.stock_qty);
        if (available.lt(qty) || new Decimal(product.stock_qty).lt(qty)) {
          throw new AppError(
            `Only ${available.toFixed(2)} ${product.unit_type} of "${product.name}" from this purchase is still in stock`,
            409,
            'INSUFFICIENT_STOCK'
          );
        }
        if (lot) {
          await productRepo.updateLotQty(lot.id, d4(new Decimal(lot.qty_available).minus(qty)), trx);
        }
        const newStock = d4(new Decimal(product.stock_qty).minus(qty));
        await productRepo.updateStock(product.id, newStock, {}, trx);

        await ledgerRepo.recordMovement(
          {
            store_id: storeId,
            product_id: product.id,
            lot_id: lot ? lot.id : null,
            movement_type: 'PURCHASE_RETURN_OUT',
            reference_type: 'PURCHASE_RETURN',
            reference_id: purchase.id,
            qty_delta: d4(qty.neg()),
            balance_after: newStock,
            notes: `Return ${returnNo} on supplier bill ${purchase.supplier_bill_no}`,
          },
          trx
        );

        await purchaseRepo.updateItemReturned(item.id, d4(alreadyReturned.plus(qty)), trx);

        const lineTotal = proportional(item.line_total, lineQty, alreadyReturned, qty);
        const lineTax = proportional(item.tax_amount, lineQty, alreadyReturned, qty);
        grandTotal = grandTotal.plus(lineTotal);
        taxTotal = taxTotal.plus(lineTax);
        lines.push({ item, qty, lineTotal: d4(lineTotal), lineTax: d4(lineTax) });
      }

      const purchaseReturn = await purchaseRepo.createReturn(
        {
          store_id: storeId,
          purchase_id: purchase.id,
          return_no: returnNo,
          return_date: returnDate,
          tax_total: d4(taxTotal),
          grand_total: d4(grandTotal),
          reason,
          created_by: payload.userId || null,
        },
        trx
      );
      for (const l of lines) {
        await purchaseRepo.createReturnItem(
          {
            purchase_return_id: purchaseReturn.id,
            purchase_item_id: l.item.id,
            product_id: l.item.product_id,
            qty: d4(l.qty),
            tax_amount: l.lineTax,
            line_total: l.lineTotal,
          },
          trx
        );
      }

      await partyRepo.adjustBalance(purchase.supplier_id, 'payable_balance', -d4(grandTotal), trx);

      await ledgerRepo.postJournalEntry(
        {
          storeId,
          entryDate: returnDate,
          referenceType: 'PURCHASE_RETURN',
          referenceId: purchaseReturn.id,
          narration: `Purchase return ${returnNo} on supplier bill ${purchase.supplier_bill_no}`,
          lines: [
            { accountId: accounts['2100'].id, debit: d4(grandTotal), credit: 0 },
            { accountId: accounts['1300'].id, debit: 0, credit: d4(grandTotal.minus(taxTotal)) },
            { accountId: accounts['1400'].id, debit: 0, credit: d4(taxTotal) },
          ],
        },
        trx
      );

      return { ...purchaseReturn, supplier_bill_no: purchase.supplier_bill_no };
    });
  }
}

module.exports = new PurchaseService();
