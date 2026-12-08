const { insertOne, table } = require('../../config/db');
const { DEFAULT_ACCOUNTS, DOCUMENT_TYPES } = require('../storeDefaults');
const { todayLocal } = require('../../utils/dates');

exports.seed = async function seed(knex) {
  const existing = await table(knex, 'stores').first();
  if (existing) return;

  const store = await insertOne(knex, 'stores', {
    name: 'FreshBasket Supermart',
    gstin: '27AAACF8899K1Z4',
    fssai_no: '11524001000991',
    phone: '+91-9820099887',
    address: 'Shop 12, Market Yard Road, Pune 411037',
  });

  const staples = await insertOne(knex, 'categories', { store_id: store.id, name: 'Staples & Grains' });
  const dairy = await insertOne(knex, 'categories', { store_id: store.id, name: 'Dairy & Bakery' });
  const snacks = await insertOne(knex, 'categories', { store_id: store.id, name: 'Beverages & Snacks' });
  const produce = await insertOne(knex, 'categories', { store_id: store.id, name: 'Fresh Produce' });

  await table(knex, 'accounts').insert(
    DEFAULT_ACCOUNTS.map((acc) => ({ store_id: store.id, ...acc }))
  );
  await table(knex, 'document_sequences').insert(
    DOCUMENT_TYPES.map((docType) => ({ store_id: store.id, doc_type: docType, fy_code: '', last_no: 0 }))
  );

  const rice = await insertOne(knex, 'products', {
    store_id: store.id,
    category_id: staples.id,
    sku: 'GR-RICE-01',
    barcode: '890100100101',
    name: 'India Gate Basmati Rice (Loose)',
    brand: 'India Gate',
    hsn_code: '10063020',
    gst_rate: 5.0,
    unit_type: 'KG',
    allow_decimal_qty: true,
    mrp: 135.0,
    selling_price: 118.0,
    cost_price: 96.0,
    stock_qty: 75.5,
    reorder_level: 20,
    is_perishable: false,
  });

  const milk = await insertOne(knex, 'products', {
    store_id: store.id,
    category_id: dairy.id,
    sku: 'GR-MILK-01',
    barcode: '890126201002',
    name: 'Amul Taaza Toned Milk 1L',
    brand: 'Amul',
    hsn_code: '04012000',
    gst_rate: 0.0,
    unit_type: 'PACK',
    allow_decimal_qty: false,
    mrp: 56.0,
    selling_price: 54.0,
    cost_price: 49.0,
    stock_qty: 40,
    reorder_level: 15,
    is_perishable: true,
  });

  const biscuit = await insertOne(knex, 'products', {
    store_id: store.id,
    category_id: snacks.id,
    sku: 'GR-BISC-01',
    barcode: '890106309103',
    name: 'Britannia Good Day Butter 200g',
    brand: 'Britannia',
    hsn_code: '19053100',
    gst_rate: 18.0,
    unit_type: 'PACK',
    allow_decimal_qty: false,
    mrp: 45.0,
    selling_price: 40.0,
    cost_price: 32.0,
    stock_qty: 60,
    reorder_level: 20,
    is_perishable: true,
  });

  const tomato = await insertOne(knex, 'products', {
    store_id: store.id,
    category_id: produce.id,
    sku: 'GR-TOM-01',
    barcode: '200000000104',
    name: 'Fresh Red Tomatoes (Loose)',
    brand: 'Local Farm',
    hsn_code: '07020000',
    gst_rate: 0.0,
    unit_type: 'KG',
    allow_decimal_qty: true,
    mrp: 45.0,
    selling_price: 38.0,
    cost_price: 26.0,
    stock_qty: 25.0,
    reorder_level: 10,
    is_perishable: true,
  });

  const soonDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const laterDate = new Date(Date.now() + 120 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const milkLot = await insertOne(knex, 'product_lots', {
    store_id: store.id,
    product_id: milk.id,
    lot_code: 'AMUL-DEC01',
    expiry_date: soonDate,
    cost_price: 49.0,
    qty_available: 40,
  });

  const biscLot = await insertOne(knex, 'product_lots', {
    store_id: store.id,
    product_id: biscuit.id,
    lot_code: 'GD-2026B',
    expiry_date: laterDate,
    cost_price: 32.0,
    qty_available: 60,
  });

  await table(knex, 'stock_movements').insert([
    {
      store_id: store.id,
      product_id: rice.id,
      movement_type: 'OPENING',
      reference_type: 'OPENING_STOCK',
      reference_id: 1,
      qty_delta: 75.5,
      balance_after: 75.5,
      notes: 'Opening loose grain stock',
    },
    {
      store_id: store.id,
      product_id: milk.id,
      lot_id: milkLot.id,
      movement_type: 'OPENING',
      reference_type: 'OPENING_STOCK',
      reference_id: 1,
      qty_delta: 40,
      balance_after: 40,
      notes: 'Opening dairy lot',
    },
    {
      store_id: store.id,
      product_id: biscuit.id,
      lot_id: biscLot.id,
      movement_type: 'OPENING',
      reference_type: 'OPENING_STOCK',
      reference_id: 1,
      qty_delta: 60,
      balance_after: 60,
      notes: 'Opening snacks stock',
    },
    {
      store_id: store.id,
      product_id: tomato.id,
      movement_type: 'OPENING',
      reference_type: 'OPENING_STOCK',
      reference_id: 1,
      qty_delta: 25,
      balance_after: 25,
      notes: 'Opening fresh produce',
    },
  ]);

  // Opening stock value: Dr Inventory, Cr Opening Balance Equity
  const openingValue = [rice, milk, biscuit, tomato].reduce(
    (sum, p) => sum + Number(p.stock_qty) * Number(p.cost_price),
    0
  );
  const accounts = await table(knex, 'accounts').where({ store_id: store.id }).whereIn('code', ['1300', '3100']);
  const acc = Object.fromEntries(accounts.map((r) => [r.code, r]));
  const opening = await insertOne(knex, 'journal_entries', {
    store_id: store.id,
    entry_date: todayLocal(),
    reference_type: 'OPENING_STOCK',
    reference_id: store.id,
    narration: 'Opening stock (sample data)',
  });
  await table(knex, 'journal_lines').insert([
    { journal_entry_id: opening.id, account_id: acc['1300'].id, debit: Number(openingValue.toFixed(4)), credit: 0 },
    { journal_entry_id: opening.id, account_id: acc['3100'].id, debit: 0, credit: Number(openingValue.toFixed(4)) },
  ]);

  await insertOne(knex, 'parties', {
    store_id: store.id,
    type: 'SUPPLIER',
    name: 'Metro Wholesale Foods & FMCG',
    phone: '+91-9811055443',
    gstin: '27AAACM9876E1Z1',
    address: 'APMC Market, Vashi, Navi Mumbai',
    credit_limit: 250000,
  });

  await insertOne(knex, 'parties', {
    store_id: store.id,
    type: 'CUSTOMER',
    name: 'Walk-in / Loyalty Member (Ananya)',
    phone: '+91-9822233445',
    address: 'Sector 4, Market Yard',
    loyalty_points: 120,
    credit_limit: 5000,
  });
};
