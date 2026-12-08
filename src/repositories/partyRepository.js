const { getDb, table, insertOne, whereCaseInsensitiveLike } = require('../config/db');

class PartyRepository {
  async list({ storeId, type, search }, dbOrTrx = getDb()) {
    const query = table(dbOrTrx, 'parties').where({ store_id: storeId });
    if (type) {
      query.andWhere((qb) => {
        qb.where({ type }).orWhere({ type: 'BOTH' });
      });
    }
    if (search && search.trim()) {
      query.andWhere((qb) => whereCaseInsensitiveLike(qb, dbOrTrx, 'name', search));
    }
    return query.orderBy('name', 'asc');
  }

  async findById(storeId, id, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'parties').where({ store_id: storeId, id }).first();
  }

  /** Locks the party row so concurrent credit bills / payments see a consistent balance. */
  async findByIdForUpdate(storeId, id, trx) {
    return table(trx, 'parties').where({ store_id: storeId, id }).forUpdate().first();
  }

  async create(data, dbOrTrx = getDb()) {
    return insertOne(dbOrTrx, 'parties', data);
  }

  async addLoyaltyPoints(partyId, pointsToAdd, trx) {
    if (!pointsToAdd || pointsToAdd <= 0) return;
    await table(trx, 'parties')
      .where({ id: partyId })
      .increment('loyalty_points', pointsToAdd);
  }

  /** field: 'receivable_balance' | 'payable_balance'; delta may be negative. */
  async adjustBalance(partyId, field, delta, trx) {
    if (!['receivable_balance', 'payable_balance'].includes(field)) {
      throw new Error(`Invalid balance field ${field}`);
    }
    if (!delta) return;
    await table(trx, 'parties').where({ id: partyId }).increment(field, delta);
  }
}

module.exports = new PartyRepository();
