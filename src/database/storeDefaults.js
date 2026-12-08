const { table } = require('../config/db');

const DEFAULT_CATEGORIES = [
  'Staples & Grains',
  'Dairy & Bakery',
  'Beverages & Snacks',
  'Fresh Produce',
  'Household & Personal Care',
];

const DEFAULT_ACCOUNTS = [
  { code: '1100', name: 'Cash in Hand', account_type: 'ASSET' },
  { code: '1110', name: 'Bank / UPI & Card Settlements', account_type: 'ASSET' },
  { code: '1200', name: 'Customer Receivables', account_type: 'ASSET' },
  { code: '1300', name: 'Grocery Inventory Asset', account_type: 'ASSET' },
  { code: '1400', name: 'Input GST Credit', account_type: 'ASSET' },
  { code: '2100', name: 'Supplier Payables', account_type: 'LIABILITY' },
  { code: '2200', name: 'Output GST Payable', account_type: 'LIABILITY' },
  { code: '3100', name: 'Opening Balance Equity', account_type: 'EQUITY' },
  { code: '4100', name: 'Retail POS Sales', account_type: 'INCOME' },
  { code: '5100', name: 'Cost of Goods Sold', account_type: 'EXPENSE' },
  { code: '5200', name: 'Spoilage & Wastage Expense', account_type: 'EXPENSE' },
  { code: '5300', name: 'Inventory Count Adjustments', account_type: 'EXPENSE' },
];

// Document numbering series (one row per store and type, locked when a number is issued).
const DOCUMENT_TYPES = ['POS_SALE', 'SALES_RETURN', 'PURCHASE_RETURN', 'RECEIPT', 'PAYMENT', 'ADJUSTMENT'];

async function seedStoreDefaults(storeId, dbOrTrx) {
  await table(dbOrTrx, 'accounts').insert(
    DEFAULT_ACCOUNTS.map((a) => ({ store_id: storeId, ...a }))
  );

  await table(dbOrTrx, 'categories').insert(
    DEFAULT_CATEGORIES.map((name) => ({ store_id: storeId, name }))
  );

  await table(dbOrTrx, 'document_sequences').insert(
    DOCUMENT_TYPES.map((docType) => ({ store_id: storeId, doc_type: docType, fy_code: '', last_no: 0 }))
  );
}

module.exports = {
  DEFAULT_CATEGORIES,
  DEFAULT_ACCOUNTS,
  DOCUMENT_TYPES,
  seedStoreDefaults,
};
