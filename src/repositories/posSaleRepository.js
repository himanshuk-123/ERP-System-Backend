const { getDb, table, insertOne } = require('../config/db');

class PosSaleRepository {
  async list(storeId, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'pos_sales as ps')
      .leftJoin('parties as c', 'c.id', 'ps.customer_id')
      .select('ps.*', 'c.name as customer_name')
      .where('ps.store_id', storeId)
      .orderBy('ps.bill_date', 'desc')
      .orderBy('ps.id', 'desc');
  }

  async findById(storeId, id, dbOrTrx = getDb()) {
    const sale = await table(dbOrTrx, 'pos_sales as ps')
      .leftJoin('parties as c', 'c.id', 'ps.customer_id')
      .select('ps.*', 'c.name as customer_name')
      .where({ 'ps.store_id': storeId, 'ps.id': id })
      .first();
    if (!sale) return null;

    const items = await table(dbOrTrx, 'pos_sale_items as psi')
      .join('products as p', 'p.id', 'psi.product_id')
      .select('psi.*', 'p.name as product_name', 'p.unit_type', 'p.barcode')
      .where('psi.pos_sale_id', id)
      .orderBy('psi.id', 'asc');

    return { ...sale, items };
  }

  async findByIdForUpdate(storeId, id, trx) {
    return table(trx, 'pos_sales').where({ store_id: storeId, id }).forUpdate().first();
  }

  async findItems(saleId, trx) {
    return table(trx, 'pos_sale_items').where({ pos_sale_id: saleId }).orderBy('id', 'asc');
  }

  async createSale(data, trx) {
    return insertOne(trx, 'pos_sales', data);
  }

  async createItem(data, trx) {
    return insertOne(trx, 'pos_sale_items', data);
  }

  async createItemLots(rows, trx) {
    if (!rows.length) return;
    await table(trx, 'pos_sale_item_lots').insert(rows);
  }

  async findItemLots(saleItemId, trx) {
    return table(trx, 'pos_sale_item_lots')
      .where({ pos_sale_item_id: saleItemId })
      .orderBy('id', 'desc');
  }

  async updateItemLotReturned(id, returnedQty, trx) {
    await table(trx, 'pos_sale_item_lots').where({ id }).update({ returned_qty: returnedQty });
  }

  async updateItemReturned(id, returnedQty, trx) {
    await table(trx, 'pos_sale_items').where({ id }).update({ returned_qty: returnedQty });
  }

  async addRefunded(saleId, amount, trx) {
    await table(trx, 'pos_sales').where({ id: saleId }).increment('refunded_total', amount);
  }

  async createReturn(data, trx) {
    return insertOne(trx, 'sales_returns', data);
  }

  async createReturnItem(data, trx) {
    return insertOne(trx, 'sales_return_items', data);
  }

  async listReturns(storeId, saleId = null, dbOrTrx = getDb()) {
    const q = table(dbOrTrx, 'sales_returns as sr')
      .join('pos_sales as ps', 'ps.id', 'sr.pos_sale_id')
      .select('sr.*', 'ps.bill_no')
      .where('sr.store_id', storeId);
    if (saleId) q.andWhere('sr.pos_sale_id', saleId);
    return q.orderBy('sr.id', 'desc');
  }
}

module.exports = new PosSaleRepository();
