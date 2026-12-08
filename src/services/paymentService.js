const Decimal = require('decimal.js');
const { getDb, table, insertOne } = require('../config/db');
const { AppError } = require('../utils/errors');
const { parsePositiveInt, parseDecimal, parseIsoDate } = require('../utils/validation');
const { todayLocal } = require('../utils/dates');
const partyRepo = require('../repositories/partyRepository');
const ledgerRepo = require('../repositories/ledgerRepository');
const sequenceRepo = require('../repositories/documentSequenceRepository');
const { accountCodeForMode } = require('../repositories/ledgerRepository');
const { d4 } = require('./stockService');

const PAYMENT_MODES = ['CASH', 'UPI', 'CARD', 'BANK'];

class PaymentService {
  async listPayments(storeId, { partyId } = {}, dbOrTrx = getDb()) {
    const q = table(dbOrTrx, 'payments as pm')
      .join('parties as p', 'p.id', 'pm.party_id')
      .select('pm.*', 'p.name as party_name', 'p.type as party_type')
      .where('pm.store_id', storeId);
    if (partyId) q.andWhere('pm.party_id', parsePositiveInt(partyId, 'partyId'));
    return q.orderBy('pm.payment_date', 'desc').orderBy('pm.id', 'desc');
  }

  /** Customer pays against their credit balance: Dr Cash/Bank, Cr Customer Receivables. */
  async recordCustomerReceipt(payload, db = getDb()) {
    return this.#record({ ...payload, direction: 'IN' }, db);
  }

  /** Store pays a supplier: Dr Supplier Payables, Cr Cash/Bank. */
  async recordSupplierPayment(payload, db = getDb()) {
    return this.#record({ ...payload, direction: 'OUT' }, db);
  }

  async #record(payload, db) {
    const { storeId, direction } = payload;
    const isReceipt = direction === 'IN';
    const partyId = parsePositiveInt(payload.partyId, isReceipt ? 'customerId' : 'supplierId');
    const amount = parseDecimal(payload.amount, 'amount', { gtZero: true });
    const mode = String(payload.mode || 'CASH').trim().toUpperCase();
    if (!PAYMENT_MODES.includes(mode)) {
      throw new AppError(`Invalid mode. Allowed: ${PAYMENT_MODES.join(', ')}`, 400, 'VALIDATION_ERROR');
    }
    const today = todayLocal();
    const paymentDate = payload.paymentDate ? parseIsoDate(payload.paymentDate, 'paymentDate') : today;
    if (paymentDate > today) {
      throw new AppError('paymentDate cannot be in the future', 400, 'INVALID_DATE');
    }

    return db.transaction(async (trx) => {
      const party = await partyRepo.findByIdForUpdate(storeId, partyId, trx);
      const wantedType = isReceipt ? 'CUSTOMER' : 'SUPPLIER';
      if (!party || (party.type !== wantedType && party.type !== 'BOTH')) {
        throw new AppError(`Valid ${wantedType.toLowerCase()} not found`, 404, 'PARTY_NOT_FOUND');
      }

      const balanceField = isReceipt ? 'receivable_balance' : 'payable_balance';
      const outstanding = new Decimal(party[balanceField] || 0);
      if (amount.gt(outstanding)) {
        throw new AppError(
          `Amount ₹${amount.toFixed(2)} is more than the outstanding balance ₹${outstanding.toFixed(2)} for ${party.name}`,
          400,
          'AMOUNT_EXCEEDS_BALANCE'
        );
      }

      const cashCode = accountCodeForMode(mode);
      const partyCode = isReceipt ? '1200' : '2100';
      const accounts = await ledgerRepo.requireAccounts(storeId, [cashCode, partyCode], trx);
      const docNo = await sequenceRepo.next(storeId, isReceipt ? 'RECEIPT' : 'PAYMENT', paymentDate, trx);

      const payment = await insertOne(trx, 'payments', {
        store_id: storeId,
        party_id: party.id,
        direction,
        doc_no: docNo,
        payment_date: paymentDate,
        amount: d4(amount),
        mode,
        reference: payload.reference ? String(payload.reference).trim().slice(0, 120) : null,
        notes: payload.notes ? String(payload.notes).trim().slice(0, 250) : null,
        created_by: payload.userId || null,
      });

      await partyRepo.adjustBalance(party.id, balanceField, -d4(amount), trx);

      const cashLine = { accountId: accounts[cashCode].id };
      const partyLine = { accountId: accounts[partyCode].id };
      await ledgerRepo.postJournalEntry(
        {
          storeId,
          entryDate: paymentDate,
          referenceType: isReceipt ? 'CUSTOMER_RECEIPT' : 'SUPPLIER_PAYMENT',
          referenceId: payment.id,
          narration: `${isReceipt ? 'Receipt from' : 'Payment to'} ${party.name} (${docNo}, ${mode})`,
          lines: isReceipt
            ? [
                { ...cashLine, debit: d4(amount), credit: 0 },
                { ...partyLine, debit: 0, credit: d4(amount) },
              ]
            : [
                { ...partyLine, debit: d4(amount), credit: 0 },
                { ...cashLine, debit: 0, credit: d4(amount) },
              ],
        },
        trx
      );

      return {
        ...payment,
        party_name: party.name,
        balance_after: d4(outstanding.minus(amount)),
      };
    });
  }
}

module.exports = new PaymentService();
module.exports.PAYMENT_MODES = PAYMENT_MODES;
