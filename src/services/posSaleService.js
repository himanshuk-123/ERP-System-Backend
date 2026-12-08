const Decimal = require('decimal.js');
const env = require('../config/env');
const { getDb } = require('../config/db');
const { AppError } = require('../utils/errors');
const { parsePositiveInt, parseIsoDate, parseDecimal } = require('../utils/validation');
const { todayLocal } = require('../utils/dates');
const productRepo = require('../repositories/productRepository');
const partyRepo = require('../repositories/partyRepository');
const posSaleRepo = require('../repositories/posSaleRepository');
const ledgerRepo = require('../repositories/ledgerRepository');
const sequenceRepo = require('../repositories/documentSequenceRepository');
const { accountCodeForMode } = require('../repositories/ledgerRepository');
const { calculatePosLine } = require('./pricingService');
const { consumeStock, d4 } = require('./stockService');

const ALLOWED_PAYMENT_MODES = ['CASH', 'UPI', 'CARD', 'CREDIT'];
const PRICE_OVERRIDE_ROLES = ['OWNER', 'MANAGER'];

class PosSaleService {
  async listSales(storeId) {
    return posSaleRepo.list(storeId);
  }

  async getSaleById(storeId, id) {
    const validId = parsePositiveInt(id, 'sale id');
    const sale = await posSaleRepo.findById(storeId, validId);
    if (!sale) throw new AppError('POS bill not found', 404, 'NOT_FOUND');
    return sale;
  }

  /**
   * Price rules:
   * - Prices are the product's GST-inclusive selling price. GST rate always comes from the
   *   product master and cannot be changed at the counter.
   * - Only OWNER/MANAGER may override the unit price, and never above MRP.
   * - CASHIER line discounts are capped at CASHIER_MAX_DISCOUNT_PCT (default 0).
   * - The bill number is issued by the server; any billNo sent by the client is ignored.
   * - CASHIER bills are always dated today; OWNER/MANAGER may set billDate (not in the future).
   */
  async createSale(payload, db = getDb()) {
    const { storeId, customerId, paymentMode = 'CASH', items } = payload;
    const role = String(payload.role || 'CASHIER').toUpperCase();
    const canOverride = PRICE_OVERRIDE_ROLES.includes(role);

    const today = todayLocal();
    let cleanBillDate = today;
    if (canOverride && payload.billDate) {
      cleanBillDate = parseIsoDate(payload.billDate, 'billDate');
      if (cleanBillDate > today) {
        throw new AppError('billDate cannot be in the future', 400, 'INVALID_DATE');
      }
    }

    const cleanMode = String(paymentMode || 'CASH').trim().toUpperCase();
    if (!ALLOWED_PAYMENT_MODES.includes(cleanMode)) {
      throw new AppError(
        `Unsupported paymentMode "${paymentMode}". Allowed: ${ALLOWED_PAYMENT_MODES.join(', ')}`,
        400,
        'VALIDATION_ERROR'
      );
    }

    if (!Array.isArray(items) || items.length === 0) {
      throw new AppError('POS cart must include at least one item', 400, 'EMPTY_ITEMS');
    }

    return db.transaction(async (trx) => {
      let customer = null;
      if (customerId !== undefined && customerId !== null && customerId !== '') {
        const validCustomerId = parsePositiveInt(customerId, 'customerId');
        customer = await partyRepo.findByIdForUpdate(storeId, validCustomerId, trx);
        if (!customer || (customer.type !== 'CUSTOMER' && customer.type !== 'BOTH')) {
          throw new AppError('Valid customer not found', 404, 'CUSTOMER_NOT_FOUND');
        }
      } else if (cleanMode === 'CREDIT') {
        throw new AppError('CREDIT bills require selecting a registered customer', 400, 'CUSTOMER_REQUIRED');
      }
      const customerName = customer ? customer.name : 'Walk-in Customer';

      // 1. Price every line (no writes yet)
      let mrpTotal = new Decimal(0);
      let subtotal = new Decimal(0);
      let discountTotal = new Decimal(0);
      let taxTotal = new Decimal(0);
      let grandTotal = new Decimal(0);
      let totalSavings = new Decimal(0);
      const priced = [];

      for (const item of items) {
        const productId = parsePositiveInt(item.productId, 'item.productId');
        const product = await productRepo.findByIdForUpdate(storeId, productId, trx);
        if (!product || product.is_active === false) {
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

        const listPrice = new Decimal(product.selling_price);
        let unitPrice = listPrice;
        if (item.unitPrice !== undefined && item.unitPrice !== null && item.unitPrice !== '') {
          const requested = parseDecimal(item.unitPrice, `unitPrice for ${product.name}`, { min: 0 });
          if (!requested.equals(listPrice)) {
            if (!canOverride) {
              throw new AppError(
                `Only a manager or owner can change the price of "${product.name}"`,
                403,
                'PRICE_OVERRIDE_FORBIDDEN'
              );
            }
            unitPrice = requested;
          }
        }
        const mrp = new Decimal(product.mrp || 0);
        if (mrp.gt(0) && unitPrice.gt(mrp)) {
          throw new AppError(
            `Price of "${product.name}" (₹${unitPrice.toFixed(2)}) cannot exceed MRP (₹${mrp.toFixed(2)})`,
            400,
            'PRICE_ABOVE_MRP'
          );
        }

        const discountPct = parseDecimal(item.discountPct ?? 0, `discountPct for ${product.name}`, {
          min: 0,
          max: 100,
        });
        if (!canOverride && discountPct.gt(env.cashierMaxDiscountPct)) {
          throw new AppError(
            `Cashiers can give at most ${env.cashierMaxDiscountPct}% discount ("${product.name}")`,
            403,
            'DISCOUNT_LIMIT_EXCEEDED'
          );
        }

        const gstRate = product.gst_rate;
        const amounts = calculatePosLine({
          qty: qtyDec,
          mrp: product.mrp,
          unitPrice,
          discountPct,
          gstRate,
        });

        mrpTotal = mrpTotal.plus(amounts.mrpTotal);
        subtotal = subtotal.plus(amounts.gross);
        discountTotal = discountTotal.plus(amounts.discountAmount);
        taxTotal = taxTotal.plus(amounts.taxAmount);
        grandTotal = grandTotal.plus(amounts.lineTotal);
        totalSavings = totalSavings.plus(amounts.mrpSavings);

        priced.push({
          productId: product.id,
          qtyDec,
          unitPrice: d4(unitPrice),
          discountPct: Number(discountPct.toFixed(2)),
          gstRate: Number(new Decimal(gstRate).toFixed(2)),
          mrp: product.mrp,
          amounts,
        });
      }

      // 2. Credit control: outstanding balance + this bill must fit the customer's limit
      if (cleanMode === 'CREDIT') {
        const limit = new Decimal(customer.credit_limit || 0);
        const outstanding = new Decimal(customer.receivable_balance || 0);
        if (limit.lte(0)) {
          throw new AppError(
            `${customerName} has no credit limit set; set one before billing on credit`,
            400,
            'CREDIT_NOT_ALLOWED'
          );
        }
        if (outstanding.plus(grandTotal).gt(limit)) {
          throw new AppError(
            `Bill total (₹${grandTotal.toFixed(2)}) plus outstanding (₹${outstanding.toFixed(
              2
            )}) exceeds ${customerName}'s credit limit (₹${limit.toFixed(2)})`,
            400,
            'CREDIT_LIMIT_EXCEEDED'
          );
        }
      }

      const accounts = await ledgerRepo.requireAccounts(
        storeId,
        [accountCodeForMode(cleanMode), '1300', '2200', '4100', '5100'],
        trx
      );

      const loyaltyPointsEarned = customer ? Math.floor(grandTotal.div(100).toNumber()) : 0;
      const billNo = await sequenceRepo.next(storeId, 'POS_SALE', cleanBillDate, trx);

      const sale = await posSaleRepo.createSale(
        {
          store_id: storeId,
          customer_id: customer ? customer.id : null,
          bill_no: billNo,
          bill_date: cleanBillDate,
          mrp_total: d4(mrpTotal),
          subtotal: d4(subtotal),
          discount_total: d4(discountTotal),
          tax_total: d4(taxTotal),
          grand_total: d4(grandTotal),
          total_savings: d4(totalSavings),
          payment_mode: cleanMode,
          loyalty_points_earned: loyaltyPointsEarned,
          status: 'POSTED',
          created_by: payload.userId || null,
        },
        trx
      );

      // 3. Take stock lot by lot (expired lots are never sold) and record each line
      let totalCogs = new Decimal(0);
      for (const line of priced) {
        const product = await productRepo.findByIdForUpdate(storeId, line.productId, trx);
        const { consumed, costTotal, newStock } = await consumeStock(
          { storeId, product, qty: line.qtyDec, asOf: cleanBillDate, allowExpired: false },
          trx
        );
        totalCogs = totalCogs.plus(costTotal);

        const saleItem = await posSaleRepo.createItem(
          {
            pos_sale_id: sale.id,
            product_id: line.productId,
            qty: d4(line.qtyDec),
            mrp: line.mrp,
            unit_price: line.unitPrice,
            discount_pct: line.discountPct,
            gst_rate: line.gstRate,
            tax_amount: line.amounts.taxAmount,
            line_total: line.amounts.lineTotal,
            cost_amount: costTotal,
          },
          trx
        );

        await posSaleRepo.createItemLots(
          consumed.map((c) => ({
            pos_sale_item_id: saleItem.id,
            lot_id: c.lotId,
            qty: c.qty,
            cost_price: c.costPrice,
          })),
          trx
        );

        await ledgerRepo.recordMovement(
          {
            store_id: storeId,
            product_id: line.productId,
            lot_id: consumed.length === 1 ? consumed[0].lotId : null,
            movement_type: 'POS_SALE_OUT',
            reference_type: 'POS_SALE',
            reference_id: sale.id,
            qty_delta: d4(line.qtyDec.neg()),
            balance_after: newStock,
            notes: `POS Bill ${billNo}`,
          },
          trx
        );
      }

      if (customer && loyaltyPointsEarned > 0) {
        await partyRepo.addLoyaltyPoints(customer.id, loyaltyPointsEarned, trx);
      }
      if (cleanMode === 'CREDIT') {
        await partyRepo.adjustBalance(customer.id, 'receivable_balance', d4(grandTotal), trx);
      }

      // 4. Journal: Dr Cash/Bank/Receivable = Cr Sales (ex-GST) + Cr Output GST; Dr COGS = Cr Inventory
      const cogs = d4(totalCogs);
      await ledgerRepo.postJournalEntry(
        {
          storeId,
          entryDate: cleanBillDate,
          referenceType: 'POS_SALE',
          referenceId: sale.id,
          narration: `POS Bill ${billNo} (${customerName})`,
          lines: [
            { accountId: accounts[accountCodeForMode(cleanMode)].id, debit: d4(grandTotal), credit: 0 },
            { accountId: accounts['4100'].id, debit: 0, credit: d4(grandTotal.minus(taxTotal)) },
            { accountId: accounts['2200'].id, debit: 0, credit: d4(taxTotal) },
            { accountId: accounts['5100'].id, debit: cogs, credit: 0 },
            { accountId: accounts['1300'].id, debit: 0, credit: cogs },
          ],
        },
        trx
      );

      return posSaleRepo.findById(storeId, sale.id, trx);
    });
  }
}

module.exports = new PosSaleService();
module.exports.ALLOWED_PAYMENT_MODES = ALLOWED_PAYMENT_MODES;
