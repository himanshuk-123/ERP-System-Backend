const { table, insertOne } = require('../config/db');
const { financialYearCode } = require('../utils/dates');

const PREFIX = {
  POS_SALE: 'INV',
  SALES_RETURN: 'SR',
  PURCHASE_RETURN: 'PR',
  RECEIPT: 'RCPT',
  PAYMENT: 'PAY',
  ADJUSTMENT: 'ADJ',
};

class DocumentSequenceRepository {
  /**
   * Issues the next gap-free number for a document type, e.g. INV/2627/000042.
   * Must run inside the same transaction as the document insert: the sequence row stays
   * locked until commit, and a rollback gives the number back.
   * The counter restarts at 1 every Indian financial year (April).
   */
  async next(storeId, docType, dateYmd, trx) {
    const prefix = PREFIX[docType];
    if (!prefix) throw new Error(`Unknown document type ${docType}`);
    const fy = financialYearCode(dateYmd);

    let row = await table(trx, 'document_sequences')
      .where({ store_id: storeId, doc_type: docType })
      .forUpdate()
      .first();

    if (!row) {
      row = await insertOne(trx, 'document_sequences', {
        store_id: storeId,
        doc_type: docType,
        fy_code: fy,
        last_no: 0,
      });
    }

    const nextNo = row.fy_code === fy ? Number(row.last_no) + 1 : 1;
    await table(trx, 'document_sequences')
      .where({ id: row.id })
      .update({ fy_code: fy, last_no: nextNo });

    return `${prefix}/${fy}/${String(nextNo).padStart(6, '0')}`;
  }
}

module.exports = new DocumentSequenceRepository();
module.exports.PREFIX = PREFIX;
