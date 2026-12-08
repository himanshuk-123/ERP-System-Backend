const { getDb, getClientName, table, insertOne, whereCaseInsensitiveLike } = require('../config/db');

function extractRows(result) {
  if (Array.isArray(result)) return result;
  if (result && Array.isArray(result.recordset)) return result.recordset;
  if (result && Array.isArray(result.rows)) return result.rows;
  return [];
}

class ProductRepository {
  async listCategories(storeId, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'categories').where({ store_id: storeId }).orderBy('name', 'asc');
  }

  async createCategory(data, dbOrTrx = getDb()) {
    return insertOne(dbOrTrx, 'categories', data);
  }

  async list({ storeId, search, categoryId }, dbOrTrx = getDb()) {
    const query = table(dbOrTrx, 'products as p')
      .leftJoin('categories as c', 'c.id', 'p.category_id')
      .select('p.*', 'c.name as category_name')
      .where('p.store_id', storeId)
      .andWhere('p.is_active', true);

    if (categoryId) {
      query.andWhere('p.category_id', categoryId);
    }

    if (search && search.trim()) {
      query.andWhere((qb) => {
        whereCaseInsensitiveLike(qb, dbOrTrx, 'p.name', search);
        qb.orWhere((sub) => whereCaseInsensitiveLike(sub, dbOrTrx, 'p.barcode', search));
        qb.orWhere((sub) => whereCaseInsensitiveLike(sub, dbOrTrx, 'p.sku', search));
        qb.orWhere((sub) => whereCaseInsensitiveLike(sub, dbOrTrx, 'p.brand', search));
      });
    }

    return query.orderBy('p.name', 'asc');
  }

  async findById(storeId, id, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'products').where({ store_id: storeId, id }).first();
  }

  async findByBarcode(storeId, barcode, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'products').where({ store_id: storeId, barcode, is_active: true }).first();
  }

  async findByIdForUpdate(storeId, id, trx) {
    const client = getClientName(trx);
    if (client === 'mssql') {
      const result = await trx.raw(
        `SELECT * FROM [products] WITH (UPDLOCK, ROWLOCK) WHERE store_id = ? AND id = ?`,
        [storeId, id]
      );
      const rows = extractRows(result);
      return rows.length ? rows[0] : null;
    }
    const query = table(trx, 'products').where({ store_id: storeId, id });
    if (client === 'pg') query.forUpdate();
    return query.first();
  }

  async create(data, dbOrTrx = getDb()) {
    return insertOne(dbOrTrx, 'products', data);
  }

  async update(storeId, id, data, dbOrTrx = getDb()) {
    await table(dbOrTrx, 'products').where({ store_id: storeId, id }).update(data);
    return this.findById(storeId, id, dbOrTrx);
  }

  /** Another product in this store already using the SKU or (active) barcode, if any. */
  async findConflict(storeId, { sku, barcode }, excludeId = null, dbOrTrx = getDb()) {
    const q = table(dbOrTrx, 'products')
      .where('store_id', storeId)
      .andWhere((w) => {
        w.where('sku', sku);
        if (barcode) w.orWhere((b) => b.where('barcode', barcode).andWhere('is_active', true));
      });
    if (excludeId) q.andWhereNot('id', excludeId);
    return q.first();
  }

  async categoryExists(storeId, categoryId, dbOrTrx = getDb()) {
    return Boolean(await table(dbOrTrx, 'categories').where({ store_id: storeId, id: categoryId }).first());
  }

  async updateStock(productId, stockQty, updates = {}, dbOrTrx = getDb()) {
    await table(dbOrTrx, 'products')
      .where({ id: productId })
      .update({ stock_qty: stockQty, ...updates });
    return table(dbOrTrx, 'products').where({ id: productId }).first();
  }

  async findLowStock(storeId, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'products as p')
      .leftJoin('categories as c', 'c.id', 'p.category_id')
      .select('p.*', 'c.name as category_name')
      .where('p.store_id', storeId)
      .andWhere('p.is_active', true)
      .andWhereRaw('p.stock_qty <= p.reorder_level')
      .orderBy('p.stock_qty', 'asc');
  }

  async findExpiringLots({ storeId, toDate }, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'product_lots as l')
      .join('products as p', 'p.id', 'l.product_id')
      .select('l.*', 'p.name as product_name', 'p.sku', 'p.unit_type')
      .where('l.store_id', storeId)
      .andWhere('l.qty_available', '>', 0)
      .whereNotNull('l.expiry_date')
      .andWhere('l.expiry_date', '<=', toDate)
      .orderBy('l.expiry_date', 'asc');
  }

  /**
   * Lots with stock, earliest expiry first; lots without an expiry date come last
   * (same order on SQL Server and PostgreSQL, which sort NULLs differently).
   */
  async findAvailableLotsFefo(storeId, productId, trx) {
    return table(trx, 'product_lots')
      .where({ store_id: storeId, product_id: productId })
      .andWhere('qty_available', '>', 0)
      .orderByRaw('CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END')
      .orderBy('expiry_date', 'asc')
      .orderBy('id', 'asc');
  }

  async findLotById(storeId, lotId, trx) {
    return table(trx, 'product_lots').where({ store_id: storeId, id: lotId }).first();
  }

  async updateLotQty(lotId, qtyAvailable, trx) {
    await table(trx, 'product_lots').where({ id: lotId }).update({ qty_available: qtyAvailable });
  }
}

module.exports = new ProductRepository();
