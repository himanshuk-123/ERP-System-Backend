const Decimal = require('decimal.js');
const { getDb } = require('../config/db');
const { AppError } = require('../utils/errors');
const { parsePositiveInt, parseDecimal } = require('../utils/validation');
const { todayLocal } = require('../utils/dates');
const productRepo = require('../repositories/productRepository');
const partyRepo = require('../repositories/partyRepository');
const posSaleRepo = require('../repositories/posSaleRepository');
const ledgerRepo = require('../repositories/ledgerRepository');
const sequenceRepo = require('../repositories/documentSequenceRepository');
const { accountCodeForMode } = require('../repositories/ledgerRepository');
const { d4 } = require('./stockService');
const { table } = require('../config/db');

const REFUND_MODES = ['CASH', 'UPI', 'CARD', 'CREDIT'];

/** Amount for `qty` of a line, computed cumulatively so a full return refunds exactly the line total. */
function proportional(total, lineQty, alreadyReturned, qty) {
  const t = new Decimal(total);
  const before = new Decimal(t.mul(alreadyReturned).div(lineQty).toFixed(4));
  const after = new Decimal(t.mul(new Decimal(alreadyReturned).plus(qty)).div(lineQty).toFixed(4));
  return after.minus(before);
}

class SalesReturnService {
  async listReturns(storeId, saleId = null) {
    return posSaleRepo.listReturns(storeId, saleId);
  }

  /**
   * Returns some or all items of a POS bill.
   * items: [{ saleItemId, qty }] — omit to return everything not yet returned.
   * refundMode: defaults to the bill's payment mode (CREDIT bills reduce the customer's balance).
   * restock: true puts goods back into the lots they came from; false writes them off as wastage.
   */
  async createReturn(payload, db = getDb()) {
    const { storeId } = payload;
    const saleId = parsePositiveInt(payload.saleId, 'sale id');
    const restock = payload.restock === undefined ? true : Boolean(payload.restock);
    const reason = payload.reason ? String(payload.reason).trim().slice(0, 250) : null;
    const returnDate = todayLocal();

    return db.transaction(async (trx) => {
      const sale = await posSaleRepo.findByIdForUpdate(storeId, saleId, trx);
      if (!sale) throw new AppError('POS bill not found', 404, 'NOT_FOUND');

      const refundMode = String(payload.refundMode || sale.payment_mode).trim().toUpperCase();
      if (!REFUND_MODES.includes(refundMode)) {
        throw new AppError(`Invalid refundMode. Allowed: ${REFUND_MODES.join(', ')}`, 400, 'VALIDATION_ERROR');
      }
      if (refundMode === 'CREDIT' && !sale.customer_id) {
        throw new AppError('A walk-in bill cannot be refunded to credit', 400, 'VALIDATION_ERROR');
      }

      const saleItems = await posSaleRepo.findItems(sale.id, trx);
      const byId = new Map(saleItems.map((i) => [Number(i.id), i]));

      let requested;
      if (Array.isArray(payload.items) && payload.items.length > 0) {
        requested = payload.items.map((r) => {
          const saleItemId = parsePositiveInt(r.saleItemId, 'saleItemId');
          const item = byId.get(saleItemId);
          if (!item) throw new AppError(`Item ${saleItemId} is not on this bill`, 404, 'NOT_FOUND');
          return { item, qty: parseDecimal(r.qty, 'qty', { gtZero: true }) };
        });
      } else {
        requested = saleItems
          .map((item) => ({ item, qty: new Decimal(item.qty).minus(item.returned_qty || 0) }))
          .filter((r) => r.qty.gt(0));
      }
      if (requested.length === 0) {
        throw new AppError('Nothing left to return on this bill', 400, 'NOTHING_TO_RETURN');
      }

      const accounts = await ledgerRepo.requireAccounts(
        storeId,
        [accountCodeForMode(refundMode), '1300', '2200', '4100', '5100', '5200'],
        trx
      );
      const returnNo = await sequenceRepo.next(storeId, 'SALES_RETURN', returnDate, trx);

      let grandTotal = new Decimal(0);
      let taxTotal = new Decimal(0);
      let costTotal = new Decimal(0);
      const lines = [];

      for (const { item, qty } of requested) {
        const lineQty = new Decimal(item.qty);
        const alreadyReturned = new Decimal(item.returned_qty || 0);
        if (alreadyReturned.plus(qty).gt(lineQty)) {
          throw new AppError(
            `Cannot return ${qty.toFixed(2)} of item ${item.id}: only ${lineQty
              .minus(alreadyReturned)
              .toFixed(2)} left on the bill`,
            400,
            'RETURN_QTY_EXCEEDED'
          );
        }

        const lineRefund = proportional(item.line_total, lineQty, alreadyReturned, qty);
        const lineTax = proportional(item.tax_amount, lineQty, alreadyReturned, qty);

        // Give the quantity back to the lots it came from (last consumed first)
        const product = await productRepo.findByIdForUpdate(storeId, item.product_id, trx);
        const lots = await posSaleRepo.findItemLots(item.id, trx);
        let remaining = qty;
        let lineCost = new Decimal(0);
        let restockedQty = new Decimal(0);
        for (const lotRow of lots) {
          if (remaining.lte(0)) break;
          const free = new Decimal(lotRow.qty).minus(lotRow.returned_qty || 0);
          if (free.lte(0)) continue;
          const take = Decimal.min(free, remaining);
          lineCost = lineCost.plus(new Decimal(take.mul(lotRow.cost_price).toFixed(4)));
          await posSaleRepo.updateItemLotReturned(
            lotRow.id,
            d4(new Decimal(lotRow.returned_qty || 0).plus(take)),
            trx
          );
          if (restock && lotRow.lot_id) {
            const lot = await productRepo.findLotById(storeId, lotRow.lot_id, trx);
            await productRepo.updateLotQty(lot.id, d4(new Decimal(lot.qty_available).plus(take)), trx);
          }
          restockedQty = restockedQty.plus(take);
          remaining = remaining.minus(take);
        }
        if (remaining.gt(0)) {
          // Bills created before lot tracking: value at the cost recorded on the line
          const unitCost = lineQty.gt(0) ? new Decimal(item.cost_amount || 0).div(lineQty) : new Decimal(0);
          lineCost = lineCost.plus(new Decimal(remaining.mul(unitCost).toFixed(4)));
          restockedQty = restockedQty.plus(remaining);
        }

        let newStock = new Decimal(product.stock_qty);
        if (restock) {
          newStock = newStock.plus(restockedQty);
          await productRepo.updateStock(product.id, d4(newStock), {}, trx);
          await ledgerRepo.recordMovement(
            {
              store_id: storeId,
              product_id: product.id,
              movement_type: 'SALES_RETURN_IN',
              reference_type: 'SALES_RETURN',
              reference_id: sale.id,
              qty_delta: d4(qty),
              balance_after: d4(newStock),
              notes: `Return ${returnNo} on ${sale.bill_no}`,
            },
            trx
          );
        }

        await posSaleRepo.updateItemReturned(item.id, d4(alreadyReturned.plus(qty)), trx);

        grandTotal = grandTotal.plus(lineRefund);
        taxTotal = taxTotal.plus(lineTax);
        costTotal = costTotal.plus(lineCost);
        lines.push({
          item,
          qty,
          lineRefund: d4(lineRefund),
          lineTax: d4(lineTax),
          lineCost: d4(lineCost),
        });
      }

      const salesReturn = await posSaleRepo.createReturn(
        {
          store_id: storeId,
          pos_sale_id: sale.id,
          return_no: returnNo,
          return_date: returnDate,
          refund_mode: refundMode,
          restocked: restock,
          tax_total: d4(taxTotal),
          grand_total: d4(grandTotal),
          cost_total: d4(costTotal),
          reason,
          created_by: payload.userId || null,
        },
        trx
      );
      for (const l of lines) {
        await posSaleRepo.createReturnItem(
          {
            sales_return_id: salesReturn.id,
            pos_sale_item_id: l.item.id,
            product_id: l.item.product_id,
            qty: d4(l.qty),
            tax_amount: l.lineTax,
            line_total: l.lineRefund,
            cost_amount: l.lineCost,
          },
          trx
        );
      }

      await posSaleRepo.addRefunded(sale.id, d4(grandTotal), trx);

      if (sale.customer_id) {
        if (refundMode === 'CREDIT') {
          await partyRepo.adjustBalance(sale.customer_id, 'receivable_balance', -d4(grandTotal), trx);
        }
        const pointsBack = Math.min(
          Math.floor(grandTotal.div(100).toNumber()),
          Number(sale.loyalty_points_earned || 0)
        );
        if (pointsBack > 0) {
          const customer = await partyRepo.findById(storeId, sale.customer_id, trx);
          const newPoints = Math.max(0, Number(customer.loyalty_points || 0) - pointsBack);
          await table(trx, 'parties').where({ id: customer.id }).update({ loyalty_points: newPoints });
        }
      }

      const cost = d4(costTotal);
      await ledgerRepo.postJournalEntry(
        {
          storeId,
          entryDate: returnDate,
          referenceType: 'SALES_RETURN',
          referenceId: salesReturn.id,
          narration: `Sales return ${returnNo} on ${sale.bill_no}${reason ? `: ${reason}` : ''}`,
          lines: [
            { accountId: accounts['4100'].id, debit: d4(grandTotal.minus(taxTotal)), credit: 0 },
            { accountId: accounts['2200'].id, debit: d4(taxTotal), credit: 0 },
            { accountId: accounts[accountCodeForMode(refundMode)].id, debit: 0, credit: d4(grandTotal) },
            { accountId: accounts[restock ? '1300' : '5200'].id, debit: cost, credit: 0 },
            { accountId: accounts['5100'].id, debit: 0, credit: cost },
          ],
        },
        trx
      );

      return { ...salesReturn, bill_no: sale.bill_no, items: lines.map((l) => ({
        saleItemId: l.item.id,
        productId: l.item.product_id,
        qty: d4(l.qty),
        refund: l.lineRefund,
      })) };
    });
  }
}

module.exports = new SalesReturnService();
