const Decimal = require('decimal.js');
const { AppError } = require('../utils/errors');
const { table, insertOne } = require('../config/db');
const productRepo = require('../repositories/productRepository');
const { ymdFromDbDate } = require('../utils/dates');

const d4 = (v) => Number(new Decimal(v).toFixed(4));

/**
 * Takes stock out of a product, lot by lot (earliest expiry first), inside a transaction
 * where the product row is already locked.
 *
 * Stock that is not in any lot (opening stock entered before lot tracking) is "untracked"
 * and is used after the lots, valued at the product's cost price.
 *
 * allowExpired=false (sales): expired lots are skipped, and the sale is refused if the
 * remaining sellable stock is not enough.
 * allowExpired=true (wastage, count adjustments): expired lots are used first.
 *
 * Returns { consumed: [{ lotId, qty, costPrice }], costTotal, newStock }.
 */
async function consumeStock({ storeId, product, qty, asOf, allowExpired = false }, trx) {
  const qtyDec = new Decimal(qty);
  const stock = new Decimal(product.stock_qty);
  const lots = await productRepo.findAvailableLotsFefo(storeId, product.id, trx);

  const isExpired = (lot) => {
    if (!lot.expiry_date) return false;
    return ymdFromDbDate(lot.expiry_date) < asOf;
  };

  const lotTotal = lots.reduce((s, l) => s.plus(l.qty_available), new Decimal(0));
  const untracked = Decimal.max(0, stock.minus(lotTotal));
  const usableLots = allowExpired ? lots : lots.filter((l) => !isExpired(l));
  const expiredQty = allowExpired
    ? new Decimal(0)
    : lots.filter(isExpired).reduce((s, l) => s.plus(l.qty_available), new Decimal(0));
  const usable = Decimal.min(
    stock,
    usableLots.reduce((s, l) => s.plus(l.qty_available), new Decimal(0)).plus(untracked)
  );

  if (usable.lt(qtyDec)) {
    const expiredNote = expiredQty.gt(0)
      ? ` (${expiredQty.toFixed(2)} ${product.unit_type} is past expiry and cannot be sold; record it as wastage)`
      : '';
    throw new AppError(
      `Insufficient stock for "${product.name}". Requested: ${qtyDec.toFixed(2)}, Available: ${usable.toFixed(
        2
      )} ${product.unit_type}${expiredNote}`,
      409,
      'INSUFFICIENT_STOCK'
    );
  }

  const consumed = [];
  let remaining = qtyDec;
  let costTotal = new Decimal(0);

  for (const lot of usableLots) {
    if (remaining.lte(0)) break;
    const lotAvail = new Decimal(lot.qty_available);
    const take = Decimal.min(lotAvail, remaining);
    await productRepo.updateLotQty(lot.id, d4(lotAvail.minus(take)), trx);
    consumed.push({ lotId: lot.id, qty: d4(take), costPrice: d4(lot.cost_price) });
    costTotal = costTotal.plus(new Decimal(take.mul(lot.cost_price).toFixed(4)));
    remaining = remaining.minus(take);
  }

  if (remaining.gt(0)) {
    consumed.push({ lotId: null, qty: d4(remaining), costPrice: d4(product.cost_price) });
    costTotal = costTotal.plus(new Decimal(remaining.mul(product.cost_price).toFixed(4)));
  }

  const newStock = d4(stock.minus(qtyDec));
  await productRepo.updateStock(product.id, newStock, {}, trx);
  product.stock_qty = newStock;

  return { consumed, costTotal: d4(costTotal), newStock };
}

/**
 * Puts stock into a lot (creating it when needed; an existing lot's cost becomes the
 * weighted average) and raises the product's stock. Returns { lot, newStock }.
 */
async function receiveStock(
  { storeId, product, qty, costPrice, lotCode, expiryDate = null, updateProductCost = false },
  trx
) {
  const qtyDec = new Decimal(qty);
  const cost = new Decimal(costPrice);

  const existing = await table(trx, 'product_lots')
    .where({ store_id: storeId, product_id: product.id, lot_code: lotCode })
    .first();

  let lot;
  if (!existing) {
    lot = await insertOne(trx, 'product_lots', {
      store_id: storeId,
      product_id: product.id,
      lot_code: lotCode,
      expiry_date: expiryDate || null,
      cost_price: d4(cost),
      qty_available: d4(qtyDec),
    });
  } else {
    const oldQty = new Decimal(existing.qty_available);
    const newQty = oldQty.plus(qtyDec);
    const avgCost = newQty.gt(0)
      ? oldQty.mul(existing.cost_price).plus(qtyDec.mul(cost)).div(newQty)
      : cost;
    await table(trx, 'product_lots')
      .where({ id: existing.id })
      .update({
        qty_available: d4(newQty),
        cost_price: d4(avgCost),
        ...(expiryDate ? { expiry_date: expiryDate } : {}),
      });
    lot = await table(trx, 'product_lots').where({ id: existing.id }).first();
  }

  const newStock = d4(new Decimal(product.stock_qty).plus(qtyDec));
  await productRepo.updateStock(
    product.id,
    newStock,
    updateProductCost ? { cost_price: d4(cost) } : {},
    trx
  );
  product.stock_qty = newStock;

  return { lot, newStock };
}

module.exports = { consumeStock, receiveStock, d4 };
