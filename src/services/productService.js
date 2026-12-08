const Decimal = require('decimal.js');
const { getDb } = require('../config/db');
const { todayLocal } = require('../utils/dates');
const { parseIsoDate } = require('../utils/validation');
const productRepo = require('../repositories/productRepository');
const ledgerRepo = require('../repositories/ledgerRepository');
const { receiveStock, d4 } = require('./stockService');
const { AppError } = require('../utils/errors');

async function assertNoConflicts(storeId, data, excludeId, trx) {
  if (data.category_id && !(await productRepo.categoryExists(storeId, data.category_id, trx))) {
    throw new AppError('Category not found in this store', 400, 'VALIDATION_ERROR');
  }
  const clash = await productRepo.findConflict(storeId, { sku: data.sku, barcode: data.barcode }, excludeId, trx);
  if (clash) {
    const what = clash.sku === data.sku ? `SKU "${data.sku}"` : `Barcode "${data.barcode}"`;
    throw new AppError(`${what} is already used by "${clash.name}"`, 409, 'DUPLICATE_PRODUCT');
  }
}

class ProductService {
  /**
   * Creates a product. Opening stock is booked like any other receipt: into a lot
   * (openingLotCode or "OPENING"), with an OPENING stock movement and a journal
   * Dr Inventory / Cr Opening Balance Equity, so the inventory account matches the shelf.
   */
  async createProduct(data, { openingLotCode, openingExpiryDate } = {}, db = getDb()) {
    const openingQty = new Decimal(data.stock_qty || 0);
    const today = todayLocal();
    const expiry = openingExpiryDate ? parseIsoDate(openingExpiryDate, 'openingExpiryDate') : null;

    return db.transaction(async (trx) => {
      await assertNoConflicts(data.store_id, data, null, trx);
      const product = await productRepo.create({ ...data, stock_qty: 0 }, trx);
      if (openingQty.lte(0)) return product;

      const accounts = await ledgerRepo.requireAccounts(data.store_id, ['1300', '3100'], trx);
      const { lot, newStock } = await receiveStock(
        {
          storeId: data.store_id,
          product,
          qty: openingQty,
          costPrice: data.cost_price || 0,
          lotCode: openingLotCode ? String(openingLotCode).trim().slice(0, 64) : 'OPENING',
          expiryDate: expiry,
        },
        trx
      );

      await ledgerRepo.recordMovement(
        {
          store_id: data.store_id,
          product_id: product.id,
          lot_id: lot.id,
          movement_type: 'OPENING',
          reference_type: 'OPENING_STOCK',
          reference_id: product.id,
          qty_delta: d4(openingQty),
          balance_after: newStock,
          notes: 'Opening stock',
        },
        trx
      );

      const value = d4(openingQty.mul(data.cost_price || 0));
      await ledgerRepo.postJournalEntry(
        {
          storeId: data.store_id,
          entryDate: today,
          referenceType: 'OPENING_STOCK',
          referenceId: product.id,
          narration: `Opening stock: ${product.name}`,
          lines: [
            { accountId: accounts['1300'].id, debit: value, credit: 0 },
            { accountId: accounts['3100'].id, debit: 0, credit: value },
          ],
        },
        trx
      );

      return productRepo.findById(data.store_id, product.id, trx);
    });
  }

  /**
   * Edits catalog details (name, codes, unit, GST, prices, reorder level, perishable flag).
   * Stock quantity is not editable here, and stock already on the shelf keeps the cost it
   * was received at: a new cost price applies to stock received from now on.
   */
  async updateProduct(storeId, productId, data, db = getDb()) {
    return db.transaction(async (trx) => {
      const existing = await productRepo.findByIdForUpdate(storeId, productId, trx);
      if (!existing) throw new AppError('Product not found', 404, 'NOT_FOUND');

      await assertNoConflicts(storeId, data, productId, trx);
      if (!data.allow_decimal_qty && !new Decimal(existing.stock_qty || 0).isInteger()) {
        throw new AppError(
          `"${existing.name}" has ${Number(existing.stock_qty)} in stock, which is not a whole number. Keep decimal quantities on, or correct the stock with a stock count first.`,
          400,
          'FRACTIONAL_QTY_NOT_ALLOWED'
        );
      }
      return productRepo.update(storeId, productId, data, trx);
    });
  }
}

module.exports = new ProductService();
