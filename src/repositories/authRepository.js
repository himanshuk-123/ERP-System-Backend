const { getDb, table, insertOne } = require('../config/db');

class AuthRepository {
  async createStore(data, trx) {
    return insertOne(trx, 'stores', data);
  }

  async findStoreById(storeId, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'stores').where({ id: storeId }).first();
  }

  async findUserByEmail(email, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'users')
      .whereRaw('LOWER(email) = LOWER(?)', [String(email).trim()])
      .first();
  }

  async findUserById(id, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'users').where({ id }).first();
  }

  async listStoreUsers(storeId, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'users')
      .select('id', 'store_id', 'name', 'email', 'phone', 'role', 'is_active', 'created_at')
      .where({ store_id: storeId })
      .orderBy('id', 'asc');
  }

  async createUser(data, dbOrTrx = getDb()) {
    return insertOne(dbOrTrx, 'users', data);
  }
}

module.exports = new AuthRepository();
