const { getDb, table, insertOne } = require('../config/db');

class PurchaseRepository {
  async list(storeId, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'purchases as pu')
      .join('parties as s', 's.id', 'pu.supplier_id')
      .select('pu.*', 's.name as supplier_name')
      .where('pu.store_id', storeId)
      .orderBy('pu.purchase_date', 'desc')
      .orderBy('pu.id', 'desc');
  }

  async findById(storeId, id, dbOrTrx = getDb()) {
    const purchase = await table(dbOrTrx, 'purchases as pu')
      .join('parties as s', 's.id', 'pu.supplier_id')
      .select('pu.*', 's.name as supplier_name')
      .where({ 'pu.store_id': storeId, 'pu.id': id })
      .first();
    if (!purchase) return null;

    const items = await table(dbOrTrx, 'purchase_items as pi')
      .join('products as p', 'p.id', 'pi.product_id')
      .leftJoin('product_lots as l', 'l.id', 'pi.lot_id')
      .select('pi.*', 'p.name as product_name', 'p.unit_type', 'l.lot_code', 'l.expiry_date')
      .where('pi.purchase_id', id)
      .orderBy('pi.id', 'asc');

    return { ...purchase, items };
  }

  async findByIdForUpdate(storeId, id, trx) {
    return table(trx, 'purchases').where({ store_id: storeId, id }).forUpdate().first();
  }

  async findItems(purchaseId, trx) {
    return table(trx, 'purchase_items').where({ purchase_id: purchaseId }).orderBy('id', 'asc');
  }

  async updateItemReturned(id, returnedQty, trx) {
    await table(trx, 'purchase_items').where({ id }).update({ returned_qty: returnedQty });
  }

  async createPurchase(data, trx) {
    return insertOne(trx, 'purchases', data);
  }

  async createItem(data, trx) {
    return insertOne(trx, 'purchase_items', data);
  }

  async createReturn(data, trx) {
    return insertOne(trx, 'purchase_returns', data);
  }

  async createReturnItem(data, trx) {
    return insertOne(trx, 'purchase_return_items', data);
  }

  async listReturns(storeId, purchaseId = null, dbOrTrx = getDb()) {
    const q = table(dbOrTrx, 'purchase_returns as pr')
      .join('purchases as pu', 'pu.id', 'pr.purchase_id')
      .select('pr.*', 'pu.supplier_bill_no')
      .where('pr.store_id', storeId);
    if (purchaseId) q.andWhere('pr.purchase_id', purchaseId);
    return q.orderBy('pr.id', 'desc');
  }
}

module.exports = new PurchaseRepository();
