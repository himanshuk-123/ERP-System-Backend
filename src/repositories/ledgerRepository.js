const Decimal = require('decimal.js');
const { getDb, table, insertOne } = require('../config/db');
const { AppError } = require('../utils/errors');

// Which ledger account a payment mode settles into.
const MODE_ACCOUNT = {
  CASH: '1100',
  UPI: '1110',
  CARD: '1110',
  BANK: '1110',
  CREDIT: '1200',
};

function accountCodeForMode(mode) {
  const code = MODE_ACCOUNT[String(mode || '').toUpperCase()];
  if (!code) throw new AppError(`Unsupported payment mode "${mode}"`, 400, 'VALIDATION_ERROR');
  return code;
}

class LedgerRepository {
  async recordMovement(entry, trx) {
    return insertOne(trx, 'stock_movements', entry);
  }

  async listWastage(storeId, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'stock_movements as sm')
      .join('products as p', 'p.id', 'sm.product_id')
      .select('sm.*', 'p.name as product_name', 'p.unit_type', 'p.cost_price')
      .where({ 'sm.store_id': storeId, 'sm.movement_type': 'WASTAGE_OUT' })
      .orderBy('sm.id', 'desc');
  }

  async getAccountMapByCode(storeId, codes, dbOrTrx = getDb()) {
    const rows = await table(dbOrTrx, 'accounts')
      .where('store_id', storeId)
      .whereIn('code', codes);
    const map = {};
    for (const row of rows) map[row.code] = row;
    return map;
  }

  /**
   * Like getAccountMapByCode, but fails the whole transaction when any account is missing,
   * so stock never moves without the matching journal entry.
   */
  async requireAccounts(storeId, codes, dbOrTrx = getDb()) {
    const unique = [...new Set(codes)];
    const map = await this.getAccountMapByCode(storeId, unique, dbOrTrx);
    const missing = unique.filter((c) => !map[c]);
    if (missing.length) {
      throw new AppError(
        `Chart of accounts is incomplete for this store (missing ${missing.join(', ')}). Run migrations before posting.`,
        500,
        'ACCOUNTS_NOT_CONFIGURED'
      );
    }
    return map;
  }

  async postJournalEntry({ storeId, entryDate, referenceType, referenceId, narration, lines }, trx) {
    const cleanLines = lines
      .map((l) => ({
        accountId: l.accountId,
        debit: new Decimal(l.debit || 0).toDecimalPlaces(4),
        credit: new Decimal(l.credit || 0).toDecimalPlaces(4),
      }))
      .filter((l) => !l.debit.isZero() || !l.credit.isZero());

    const totalDr = cleanLines.reduce((s, l) => s.plus(l.debit), new Decimal(0));
    const totalCr = cleanLines.reduce((s, l) => s.plus(l.credit), new Decimal(0));
    if (!totalDr.equals(totalCr)) {
      throw new AppError(
        `Unbalanced journal for ${referenceType} ${referenceId}: Dr ${totalDr.toFixed(4)} vs Cr ${totalCr.toFixed(4)}`,
        500,
        'UNBALANCED_JOURNAL'
      );
    }
    if (cleanLines.length === 0) return null;

    const entry = await insertOne(trx, 'journal_entries', {
      store_id: storeId,
      entry_date: entryDate,
      reference_type: referenceType,
      reference_id: referenceId,
      narration: narration ? String(narration).slice(0, 300) : null,
    });

    const formatted = cleanLines.map((line) => ({
      journal_entry_id: entry.id,
      account_id: line.accountId,
      debit: Number(line.debit.toFixed(4)),
      credit: Number(line.credit.toFixed(4)),
    }));

    await table(trx, 'journal_lines').insert(formatted);
    return entry;
  }

  async getTrialBalance(storeId, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'accounts as a')
      .leftJoin('journal_lines as jl', 'jl.account_id', 'a.id')
      .select('a.id', 'a.code', 'a.name', 'a.account_type')
      .sum({ total_debit: dbOrTrx.raw('COALESCE(jl.debit, 0)') })
      .sum({ total_credit: dbOrTrx.raw('COALESCE(jl.credit, 0)') })
      .where('a.store_id', storeId)
      .groupBy('a.id', 'a.code', 'a.name', 'a.account_type')
      .orderBy('a.code', 'asc');
  }
}

module.exports = new LedgerRepository();
module.exports.accountCodeForMode = accountCodeForMode;
module.exports.MODE_ACCOUNT = MODE_ACCOUNT;
