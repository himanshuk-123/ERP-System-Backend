const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const knex = require('knex');

const { buildKnexConfig } = require('../knexfile');
const { table, setDb } = require('../src/config/db');
const env = require('../src/config/env');
const { calculatePosLine, calculatePurchaseLine } = require('../src/services/pricingService');
const { toLocalYmd, financialYearCode } = require('../src/utils/dates');
const sequenceRepo = require('../src/repositories/documentSequenceRepository');
const posSaleService = require('../src/services/posSaleService');
const { signToken } = require('../src/services/authService');
const authService = require('../src/services/authService');
const authRepo = require('../src/repositories/authRepository');
const {
  WhatsappService,
  parseGroceryBillCommand,
  parseWastageCommand,
} = require('../src/services/whatsappService');
const productRepo = require('../src/repositories/productRepository');
const partyRepo = require('../src/repositories/partyRepository');
const posSaleRepo = require('../src/repositories/posSaleRepository');
const ledgerRepo = require('../src/repositories/ledgerRepository');
const whatsappRepo = require('../src/repositories/whatsappRepository');
const { createApp } = require('../src/app');
const { verifyMetaSignature } = require('../src/controllers/whatsappController');

describe('Grocery ERP Schema & Switcher Configuration', () => {
  it('builds MS SQL Server and PostgreSQL configs with no custom schema', () => {
    const ms = buildKnexConfig('mssql');
    const pg = buildKnexConfig('pg');
    assert.equal(ms.client, 'mssql');
    assert.equal(ms.migrations.schemaName, undefined);
    assert.equal(pg.client, 'pg');
    assert.equal(pg.migrations.schemaName, undefined);
  });

  it('queries plain table names in the default schema', () => {
    const kMs = knex({ client: 'mssql' });
    const kPg = knex({ client: 'pg' });
    assert.match(table(kMs, 'pos_sales').toSQL().sql, /from \[pos_sales\]/);
    assert.match(table(kPg, 'pos_sales').toSQL().sql, /from "pos_sales"/);
  });
});

describe('Grocery Pricing & Weight Rules', () => {
  it('treats selling price as GST-inclusive so the customer never pays above MRP', () => {
    const res = calculatePosLine({ qty: 1.25, mrp: 135, unitPrice: 118, discountPct: 0, gstRate: 5 });
    assert.equal(res.mrpTotal, 168.75);
    assert.equal(res.gross, 147.5);
    assert.equal(res.lineTotal, 147.5);
    assert.equal(res.taxableValue, 140.4762);
    assert.equal(res.taxAmount, 7.0238);
    assert.equal(res.taxableValue + res.taxAmount, res.lineTotal);
    assert.equal(res.mrpSavings, 21.25);

    // Biscuit: MRP 45, price 40, 18% GST -> customer pays 40, not 47.20
    const bisc = calculatePosLine({ qty: 1, mrp: 45, unitPrice: 40, gstRate: 18 });
    assert.equal(bisc.lineTotal, 40);
    assert.ok(bisc.lineTotal <= 45);
    assert.equal(bisc.taxAmount, 6.1017);
  });

  it('adds GST on top of supplier cost for purchases', () => {
    const res = calculatePurchaseLine({ qty: 10, costPrice: 32, gstRate: 18 });
    assert.equal(res.taxableValue, 320);
    assert.equal(res.taxAmount, 57.6);
    assert.equal(res.lineTotal, 377.6);
  });

  it('formats business dates in IST, not UTC', () => {
    // 20:00 UTC on 6 Dec is 01:30 IST on 7 Dec
    assert.equal(toLocalYmd(new Date('2026-12-06T20:00:00Z'), 'Asia/Kolkata'), '2026-12-07');
    assert.equal(financialYearCode('2027-03-31'), '2627');
    assert.equal(financialYearCode('2027-04-01'), '2728');
  });
});

describe('POS checkout rules', () => {
  const products = {
    1: { id: 1, name: 'Basmati Rice (Loose)', unit_type: 'KG', allow_decimal_qty: true, mrp: 135, selling_price: 118, cost_price: 96, gst_rate: 5, stock_qty: 50 },
    2: { id: 2, name: 'Britannia Good Day 200g', unit_type: 'PACK', allow_decimal_qty: false, mrp: 45, selling_price: 40, cost_price: 32, gst_rate: 18, stock_qty: 20 },
    3: { id: 3, name: 'Amul Milk 1L', unit_type: 'PACK', allow_decimal_qty: false, mrp: 56, selling_price: 54, cost_price: 49, gst_rate: 0, stock_qty: 10 },
  };
  // milk: 6 expired units (cost 45) + 4 good units (cost 50)
  const lots = {
    3: [
      { id: 31, qty_available: 6, cost_price: 45, expiry_date: '2020-01-01' },
      { id: 32, qty_available: 4, cost_price: 50, expiry_date: '2099-01-01' },
    ],
  };

  function withMocks(fn, { customer = null } = {}) {
    const saved = {
      findByIdForUpdate: productRepo.findByIdForUpdate,
      findAvailableLotsFefo: productRepo.findAvailableLotsFefo,
      updateStock: productRepo.updateStock,
      updateLotQty: productRepo.updateLotQty,
      createSale: posSaleRepo.createSale,
      createItem: posSaleRepo.createItem,
      createItemLots: posSaleRepo.createItemLots,
      findById: posSaleRepo.findById,
      recordMovement: ledgerRepo.recordMovement,
      requireAccounts: ledgerRepo.requireAccounts,
      postJournalEntry: ledgerRepo.postJournalEntry,
      partyFind: partyRepo.findByIdForUpdate,
      adjustBalance: partyRepo.adjustBalance,
      addLoyalty: partyRepo.addLoyaltyPoints,
      next: sequenceRepo.next,
    };
    const captured = { journals: [], items: [], itemLots: [], sale: null, balances: [] };
    productRepo.findByIdForUpdate = async (_s, id) => ({ ...products[id] });
    productRepo.findAvailableLotsFefo = async (_s, id) => (lots[id] || []).map((l) => ({ ...l }));
    productRepo.updateStock = async () => ({});
    productRepo.updateLotQty = async () => {};
    posSaleRepo.createSale = async (data) => {
      captured.sale = data;
      return { id: 10, ...data };
    };
    posSaleRepo.createItem = async (d) => {
      captured.items.push(d);
      return { id: 100 + captured.items.length, ...d };
    };
    posSaleRepo.createItemLots = async (rows) => captured.itemLots.push(...rows);
    posSaleRepo.findById = async (_s, id) => ({ id, ...captured.sale });
    ledgerRepo.recordMovement = async () => ({});
    ledgerRepo.requireAccounts = async (_s, codes) =>
      Object.fromEntries(codes.map((c) => [c, { id: Number(c), code: c }]));
    ledgerRepo.postJournalEntry = async (j) => captured.journals.push(j);
    partyRepo.findByIdForUpdate = async () => customer;
    partyRepo.adjustBalance = async (...args) => captured.balances.push(args);
    partyRepo.addLoyaltyPoints = async () => {};
    sequenceRepo.next = async () => 'INV/2627/000001';

    const restore = () => {
      productRepo.findByIdForUpdate = saved.findByIdForUpdate;
      productRepo.findAvailableLotsFefo = saved.findAvailableLotsFefo;
      productRepo.updateStock = saved.updateStock;
      productRepo.updateLotQty = saved.updateLotQty;
      posSaleRepo.createSale = saved.createSale;
      posSaleRepo.createItem = saved.createItem;
      posSaleRepo.createItemLots = saved.createItemLots;
      posSaleRepo.findById = saved.findById;
      ledgerRepo.recordMovement = saved.recordMovement;
      ledgerRepo.requireAccounts = saved.requireAccounts;
      ledgerRepo.postJournalEntry = saved.postJournalEntry;
      partyRepo.findByIdForUpdate = saved.partyFind;
      partyRepo.adjustBalance = saved.adjustBalance;
      partyRepo.addLoyaltyPoints = saved.addLoyalty;
      sequenceRepo.next = saved.next;
    };
    return Promise.resolve(fn(captured)).finally(restore);
  }

  const fakeDb = { transaction: async (fn) => fn({}) };
  const sale = (extra) =>
    posSaleService.createSale({ storeId: 1, paymentMode: 'CASH', role: 'CASHIER', ...extra }, fakeDb);

  it('blocks fractional quantities on whole-pack items and allows decimals on KG items', () =>
    withMocks(async (captured) => {
      await assert.rejects(
        () => sale({ items: [{ productId: 2, qty: 1.5 }] }),
        (err) => err.code === 'FRACTIONAL_QTY_NOT_ALLOWED'
      );
      const ok = await sale({ paymentMode: 'UPI', items: [{ productId: 1, qty: 1.25 }] });
      assert.equal(ok.id, 10);
      assert.equal(captured.sale.bill_no, 'INV/2627/000001');
      assert.equal(captured.sale.grand_total, 147.5);
    }));

  it('ignores client bill numbers and posts a balanced journal to the right account', () =>
    withMocks(async (captured) => {
      await sale({ billNo: 'HACKED-1', paymentMode: 'UPI', items: [{ productId: 2, qty: 2 }] });
      assert.equal(captured.sale.bill_no, 'INV/2627/000001');
      const lines = captured.journals[0].lines;
      const dr = lines.reduce((s, l) => s + l.debit, 0);
      const cr = lines.reduce((s, l) => s + l.credit, 0);
      assert.equal(Number(dr.toFixed(4)), Number(cr.toFixed(4)));
      assert.equal(lines[0].accountId, 1110); // UPI settles to bank, not cash
      assert.equal(lines[0].debit, 80);
    }));

  it('stops cashiers from changing price, GST or giving discounts', () =>
    withMocks(async (captured) => {
      await assert.rejects(
        () => sale({ items: [{ productId: 2, qty: 1, unitPrice: 0 }] }),
        (err) => err.code === 'PRICE_OVERRIDE_FORBIDDEN'
      );
      await assert.rejects(
        () => sale({ items: [{ productId: 2, qty: 1, discountPct: 50 }] }),
        (err) => err.code === 'DISCOUNT_LIMIT_EXCEEDED'
      );
      await sale({ items: [{ productId: 2, qty: 1, gstRate: 0 }] });
      assert.equal(captured.items[0].gst_rate, 18); // GST always from the product master
    }));

  it('lets managers override price but never above MRP', () =>
    withMocks(async (captured) => {
      await assert.rejects(
        () => sale({ role: 'MANAGER', items: [{ productId: 2, qty: 1, unitPrice: 50 }] }),
        (err) => err.code === 'PRICE_ABOVE_MRP'
      );
      await sale({ role: 'MANAGER', items: [{ productId: 2, qty: 1, unitPrice: 35, discountPct: 10 }] });
      assert.equal(captured.sale.grand_total, 31.5);
    }));

  it('never sells expired lots and costs the sale from the lots used', () =>
    withMocks(async (captured) => {
      await assert.rejects(
        () => sale({ items: [{ productId: 3, qty: 5 }] }),
        (err) => err.code === 'INSUFFICIENT_STOCK' && /past expiry/.test(err.message)
      );
      await sale({ items: [{ productId: 3, qty: 3 }] });
      assert.deepEqual(captured.itemLots, [{ pos_sale_item_id: 101, lot_id: 32, qty: 3, cost_price: 50 }]);
      assert.equal(captured.items[0].cost_amount, 150);
    }));

  it('checks outstanding balance against the credit limit and raises the receivable', async () => {
    await withMocks(
      async () => {
        await assert.rejects(
          () => sale({ customerId: 2, paymentMode: 'CREDIT', items: [{ productId: 1, qty: 1 }] }),
          (err) => err.code === 'CREDIT_LIMIT_EXCEEDED'
        );
      },
      { customer: { id: 2, type: 'CUSTOMER', name: 'Ananya', credit_limit: 200, receivable_balance: 150 } }
    );
    await withMocks(
      async () => {
        await assert.rejects(
          () => sale({ customerId: 2, paymentMode: 'CREDIT', items: [{ productId: 1, qty: 1 }] }),
          (err) => err.code === 'CREDIT_NOT_ALLOWED'
        );
      },
      { customer: { id: 2, type: 'CUSTOMER', name: 'Ananya', credit_limit: 0, receivable_balance: 0 } }
    );
    await withMocks(
      async (captured) => {
        await sale({ customerId: 2, paymentMode: 'CREDIT', items: [{ productId: 1, qty: 1 }] });
        assert.deepEqual(captured.balances[0].slice(0, 3), [2, 'receivable_balance', 118]);
        assert.equal(captured.journals[0].lines[0].accountId, 1200);
      },
      { customer: { id: 2, type: 'CUSTOMER', name: 'Ananya', credit_limit: 5000, receivable_balance: 0 } }
    );
  });

  it('refuses to post when the chart of accounts is incomplete', () =>
    withMocks(async () => {
      ledgerRepo.requireAccounts = async () => {
        throw Object.assign(new Error('missing'), { code: 'ACCOUNTS_NOT_CONFIGURED' });
      };
      await assert.rejects(
        () => sale({ items: [{ productId: 1, qty: 1 }] }),
        (err) => err.code === 'ACCOUNTS_NOT_CONFIGURED'
      );
    }));

  it('rejects unbalanced journal entries', async () => {
    const orig = ledgerRepo.postJournalEntry;
    try {
      await assert.rejects(
        () =>
          ledgerRepo.postJournalEntry(
            {
              storeId: 1,
              entryDate: '2026-12-06',
              referenceType: 'TEST',
              referenceId: 1,
              lines: [
                { accountId: 1, debit: 10, credit: 0 },
                { accountId: 2, debit: 0, credit: 9.99 },
              ],
            },
            {}
          ),
        (err) => err.code === 'UNBALANCED_JOURNAL'
      );
    } finally {
      ledgerRepo.postJournalEntry = orig;
    }
  });
});

describe('Grocery ERP HTTP Endpoints & Multi-Tenant JWT Security', () => {
  it('blocks unauthenticated API access with 401 and isolates storeId strictly from JWT', async () => {
    setDb({
      client: { config: { client: 'mssql' } },
      raw: async () => [{ ok: 1 }],
    });

    const origList = productRepo.list;
    let capturedStoreId = null;
    productRepo.list = async ({ storeId }) => {
      capturedStoreId = storeId;
      return [];
    };

    const app = createApp();
    const server = app.listen(0);
    const { port } = server.address();
    const store2Token = signToken({
      id: 9,
      store_id: 2,
      role: 'OWNER',
      email: 'owner@store2.in',
    });

    try {
      const health = await new Promise((resolve, reject) => {
        http
          .get(`http://127.0.0.1:${port}/health`, (res) => {
            let b = '';
            res.on('data', (c) => (b += c));
            res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b) }));
          })
          .on('error', reject);
      });
      assert.equal(health.status, 200);
      assert.equal(health.body.service, 'grocery-erp');

      // Unauthenticated request -> 401
      const unauth = await new Promise((resolve, reject) => {
        http
          .get(`http://127.0.0.1:${port}/api/v1/products`, (res) => {
            let b = '';
            res.on('data', (c) => (b += c));
            res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b) }));
          })
          .on('error', reject);
      });
      assert.equal(unauth.status, 401);
      assert.equal(unauth.body.error.code, 'UNAUTHORIZED');

      // Store 2 token with spoofed x-store-id: 1 MUST still query storeId === 2
      const spoofed = await new Promise((resolve, reject) => {
        http
          .get(
            `http://127.0.0.1:${port}/api/v1/products?storeId=1`,
            {
              headers: {
                Authorization: `Bearer ${store2Token}`,
                'x-store-id': '1',
              },
            },
            (res) => {
              let b = '';
              res.on('data', (c) => (b += c));
              res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b) }));
            }
          )
          .on('error', reject);
      });
      assert.equal(spoofed.status, 200);
      assert.equal(capturedStoreId, 2);

      const badId = await new Promise((resolve, reject) => {
        http
          .get(
            `http://127.0.0.1:${port}/api/v1/pos-sales/abc`,
            { headers: { Authorization: `Bearer ${store2Token}` } },
            (res) => {
              let b = '';
              res.on('data', (c) => (b += c));
              res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b) }));
            }
          )
          .on('error', reject);
      });
      assert.equal(badId.status, 400);
      assert.equal(badId.body.error.code, 'VALIDATION_ERROR');

      const badProd = await new Promise((resolve, reject) => {
        const body = JSON.stringify({
          sku: 'TEST-OVER-MRP',
          name: 'Overpriced Item',
          hsnCode: '1905',
          unitType: 'PACK',
          mrp: 20,
          sellingPrice: 25,
          stockQty: 5,
        });
        const r = http.request(
          `http://127.0.0.1:${port}/api/v1/products`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${store2Token}`,
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(body),
            },
          },
          (res) => {
            let b = '';
            res.on('data', (c) => (b += c));
            res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b) }));
          }
        );
        r.on('error', reject);
        r.write(body);
        r.end();
      });
      assert.equal(badProd.status, 400);
      assert.match(badProd.body.error.message, /MRP/i);
    } finally {
      productRepo.list = origList;
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('onboards a new store with automatic Chart of Accounts and default categories', async () => {
    const origFindEmail = authRepo.findUserByEmail;
    const origCreateStore = authRepo.createStore;
    const origCreateUser = authRepo.createUser;

    const insertedTables = [];
    const fakeTrx = (tbl) => ({
      insert: async (rows) => {
        insertedTables.push({ tbl, count: Array.isArray(rows) ? rows.length : 1 });
        return [];
      },
    });
    const fakeDb = { transaction: async (fn) => fn(fakeTrx) };

    authRepo.findUserByEmail = async () => null;
    authRepo.createStore = async (data) => ({ id: 5, ...data });
    authRepo.createUser = async (data) => ({ id: 12, ...data });

    try {
      const res = await authService.registerStore(
        {
          storeName: 'GreenMart Express',
          ownerName: 'Priya Nair',
          email: 'priya@greenmart.in',
          password: 'Password@123',
        },
        fakeDb
      );
      assert.equal(res.store.id, 5);
      assert.equal(res.user.store_id, 5);
      assert.equal(res.user.role, 'OWNER');
      assert.equal(res.user.password_hash, undefined);
      assert.ok(res.token);
      assert.deepEqual(insertedTables, [
        { tbl: 'accounts', count: 12 },
        { tbl: 'categories', count: 5 },
        { tbl: 'document_sequences', count: 6 },
      ]);
    } finally {
      authRepo.findUserByEmail = origFindEmail;
      authRepo.createStore = origCreateStore;
      authRepo.createUser = origCreateUser;
    }
  });
});

describe('Grocery WhatsApp Integration & Commands', () => {
  it('parses decimal weight POS bill and wastage commands', () => {
    const bill = parseGroceryBillCommand('bill 1.25 kg rice to Ananya by upi');
    assert.equal(bill.qty, 1.25);
    assert.equal(bill.itemQuery, 'rice');
    assert.equal(bill.customerQuery, 'Ananya');
    assert.equal(bill.paymentMode, 'UPI');

    const waste = parseWastageCommand('wastage 1.5 kg tomato reason Bruised');
    assert.equal(waste.qty, 1.5);
    assert.equal(waste.itemQuery, 'tomato');
    assert.equal(waste.reason, 'Bruised');
  });

  it('verifies GET challenge and enforces X-Hub-Signature-256 on POST', async () => {
    const origSecret = env.whatsapp.appSecret;
    const origVerify = env.whatsapp.verifyToken;
    env.whatsapp.appSecret = 'grocery_secret';
    env.whatsapp.verifyToken = 'grocery_verify';

    const app = createApp();
    const server = app.listen(0);
    const { port } = server.address();

    try {
      const okGet = await new Promise((resolve, reject) => {
        http
          .get(
            `http://127.0.0.1:${port}/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=grocery_verify&hub.challenge=9876`,
            (res) => {
              let b = '';
              res.on('data', (c) => (b += c));
              res.on('end', () => resolve({ status: res.statusCode, body: b }));
            }
          )
          .on('error', reject);
      });
      assert.equal(okGet.status, 200);
      assert.equal(okGet.body, '9876');

      const payload = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
      const badPost = await new Promise((resolve, reject) => {
        const r = http.request(
          `http://127.0.0.1:${port}/api/v1/webhooks/whatsapp`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': 'sha256=bad' },
          },
          (res) => resolve({ status: res.statusCode })
        );
        r.on('error', reject);
        r.write(payload);
        r.end();
      });
      assert.equal(badPost.status, 401);

      const sig =
        'sha256=' + crypto.createHmac('sha256', 'grocery_secret').update(payload).digest('hex');
      const goodPost = await new Promise((resolve, reject) => {
        const r = http.request(
          `http://127.0.0.1:${port}/api/v1/webhooks/whatsapp`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig },
          },
          (res) => {
            let b = '';
            res.on('data', (c) => (b += c));
            res.on('end', () => resolve({ status: res.statusCode, body: b }));
          }
        );
        r.on('error', reject);
        r.write(payload);
        r.end();
      });
      assert.equal(goodPost.status, 200);
      assert.equal(goodPost.body, 'EVENT_RECEIVED');
    } finally {
      env.whatsapp.appSecret = origSecret;
      env.whatsapp.verifyToken = origVerify;
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('creates a draft weight bill with Confirm buttons and posts POS sale on tap', async () => {
    const origFindUser = whatsappRepo.findActiveUserByPhone;
    const origCreateSess = whatsappRepo.createSession;
    const origFindSess = whatsappRepo.findPendingSession;
    const origUpdateSess = whatsappRepo.updateSessionStatus;
    const origClaim = whatsappRepo.claimSession;
    const origMark = whatsappRepo.markInboundMessage;
    const origProdList = productRepo.list;
    const origCreateSale = posSaleService.createSale;
    const seenIds = new Set();
    let saleCount = 0;

    const sent = [];
    const svc = new WhatsappService({
      sendTextMessage: async (m) => sent.push({ kind: 'text', ...m }),
      sendConfirmButtons: async (m) => sent.push({ kind: 'buttons', ...m }),
    });

    let sess = null;
    let salePayload = null;

    whatsappRepo.findActiveUserByPhone = async () => ({
      id: 1,
      store_id: 1,
      phone_e164: '918468087211',
      role: 'OWNER',
    });
    productRepo.list = async () => [
      {
        id: 1,
        name: 'India Gate Basmati Rice (Loose)',
        category_name: 'Staples & Grains',
        unit_type: 'KG',
        allow_decimal_qty: true,
        mrp: 135,
        selling_price: 118,
        gst_rate: 5,
        stock_qty: 50,
      },
    ];
    whatsappRepo.createSession = async (d) => {
      sess = { id: 7, ...d, store_id: d.storeId, draft_payload: JSON.stringify(d.draftPayload), status: 'PENDING_CONFIRM' };
      return sess;
    };
    whatsappRepo.findPendingSession = async () => sess;
    whatsappRepo.updateSessionStatus = async (_id, st) => {
      sess.status = st;
      return sess;
    };
    whatsappRepo.claimSession = async () => {
      if (sess.status !== 'PENDING_CONFIRM') return false;
      sess.status = 'PROCESSING';
      return true;
    };
    whatsappRepo.markInboundMessage = async (id) => {
      if (seenIds.has(id)) return false;
      seenIds.add(id);
      return true;
    };
    posSaleService.createSale = async (p) => {
      saleCount += 1;
      salePayload = p;
      return {
        bill_no: 'INV/2627/000001',
        customer_name: 'Walk-in Customer',
        total_savings: 21.25,
        grand_total: 154.88,
        payment_mode: 'CASH',
      };
    };

    try {
      await svc.handleIncomingMessage({
        from: '918468087211',
        type: 'text',
        text: { body: 'bill 1.25 kg rice' },
      });
      assert.equal(sent[0].kind, 'buttons');
      assert.equal(sent[0].confirmId, 'confirm:7');

      const tap = {
        id: 'wamid.TAP1',
        from: '918468087211',
        type: 'interactive',
        interactive: { button_reply: { id: 'confirm:7', title: '✅ Confirm Bill' } },
      };
      await svc.handleIncomingMessage(tap);
      assert.equal(salePayload.items[0].qty, 1.25);
      assert.equal(salePayload.role, 'OWNER');
      assert.equal(salePayload.billNo, undefined);
      assert.equal(sess.status, 'CONFIRMED');
      assert.match(sent[1].text, /POS Bill Completed/);

      // Meta re-delivers the same message, and the user taps Confirm again: still one sale.
      await svc.handleIncomingMessage(tap);
      await svc.handleIncomingMessage({ ...tap, id: 'wamid.TAP2' });
      assert.equal(saleCount, 1);
      assert.match(sent[sent.length - 1].text, /No active pending draft|already processed/);
    } finally {
      whatsappRepo.claimSession = origClaim;
      whatsappRepo.markInboundMessage = origMark;
      whatsappRepo.findActiveUserByPhone = origFindUser;
      whatsappRepo.createSession = origCreateSess;
      whatsappRepo.findPendingSession = origFindSess;
      whatsappRepo.updateSessionStatus = origUpdateSess;
      productRepo.list = origProdList;
      posSaleService.createSale = origCreateSale;
    }
  });

  it('does not let a WhatsApp cashier record wastage or see the summary', async () => {
    const origFindUser = whatsappRepo.findActiveUserByPhone;
    const sent = [];
    const svc = new WhatsappService({
      sendTextMessage: async (m) => sent.push(m),
      sendConfirmButtons: async (m) => sent.push(m),
    });
    whatsappRepo.findActiveUserByPhone = async () => ({ id: 2, store_id: 1, role: 'CASHIER' });
    try {
      await svc.handleIncomingMessage({ from: '919999999999', type: 'text', text: { body: 'wastage 2 milk' } });
      await svc.handleIncomingMessage({ from: '919999999999', type: 'text', text: { body: 'summary' } });
      assert.match(sent[0].text, /Only an owner or manager can record wastage/);
      assert.match(sent[1].text, /Only an owner or manager can view the sales summary/);
    } finally {
      whatsappRepo.findActiveUserByPhone = origFindUser;
    }
  });

  it('never moves a WhatsApp number that belongs to another store', async () => {
    const existing = { id: 4, store_id: 1, phone_e164: '918468087211', role: 'OWNER' };
    const fakeDb = () => ({ where: () => ({ first: async () => existing }) });
    await assert.rejects(
      () => whatsappRepo.registerUser({ storeId: 2, phoneE164: '+91 84680 87211' }, fakeDb),
      (err) => err.code === 'PHONE_IN_USE'
    );
    await assert.rejects(
      () => whatsappRepo.registerUser({ storeId: 1, phoneE164: '918468087211', role: 'SUPERADMIN' }, fakeDb),
      (err) => err.code === 'VALIDATION_ERROR'
    );
  });

  it('rejects unsigned webhooks when WA_APP_SECRET is not configured', () => {
    const origSecret = env.whatsapp.appSecret;
    const origAllow = env.whatsapp.allowUnsignedWebhooks;
    env.whatsapp.appSecret = '';
    env.whatsapp.allowUnsignedWebhooks = false;
    try {
      assert.equal(verifyMetaSignature({ headers: {}, rawBody: Buffer.from('{}') }), false);
    } finally {
      env.whatsapp.appSecret = origSecret;
      env.whatsapp.allowUnsignedWebhooks = origAllow;
    }
  });
});

describe('Production configuration guard', () => {
  it('refuses weak secrets and unencrypted remote databases in production', () => {
    const problems = env.validateProductionConfig({
      ...env,
      isProduction: true,
      jwtSecret: 'short',
      dbClient: 'mssql',
      mssql: { ...env.mssql, host: '10.0.0.5', encrypt: false, allowUnencrypted: false },
      whatsapp: { ...env.whatsapp, accessToken: 'x', appSecret: '' },
    });
    assert.ok(problems.some((p) => /JWT_SECRET/.test(p)));
    assert.ok(problems.some((p) => /WA_APP_SECRET/.test(p)));
    assert.ok(problems.some((p) => /MSSQL_ENCRYPT/.test(p)));
  });
});

describe('Product editing', () => {
  const productService = require('../src/services/productService');
  const fakeDb = { transaction: async (fn) => fn({}) };
  const base = {
    category_id: null, sku: 'SUGAR-1KG', barcode: null, name: 'Sugar 1kg', brand: null,
    hsn_code: '1701', gst_rate: 5, unit_type: 'PACK', allow_decimal_qty: false,
    mrp: 65, selling_price: 60, cost_price: 55, reorder_level: 5, is_perishable: false,
  };

  function stubRepo(overrides) {
    const saved = {};
    for (const [k, fn] of Object.entries(overrides)) {
      saved[k] = productRepo[k];
      productRepo[k] = fn;
    }
    return () => Object.assign(productRepo, saved);
  }

  it('updates catalog fields without touching stock', async () => {
    let updated = null;
    const restore = stubRepo({
      findByIdForUpdate: async () => ({ id: 1, name: 'Sugan 1kg', stock_qty: 20 }),
      findConflict: async () => null,
      update: async (storeId, id, data) => {
        updated = { storeId, id, data };
        return { id, ...data, stock_qty: 20 };
      },
    });
    try {
      const res = await productService.updateProduct(1, 1, base, fakeDb);
      assert.equal(updated.storeId, 1);
      assert.equal(updated.data.unit_type, 'PACK');
      assert.equal('stock_qty' in updated.data, false);
      assert.equal(res.stock_qty, 20);
    } finally {
      restore();
    }
  });

  it('rejects a SKU already used by another product, and unknown products', async () => {
    const restore = stubRepo({
      findByIdForUpdate: async (s, id) => (id === 1 ? { id: 1, name: 'Sugar', stock_qty: 0 } : null),
      findConflict: async () => ({ id: 2, sku: 'SUGAR-1KG', name: 'Other Sugar' }),
    });
    try {
      await assert.rejects(() => productService.updateProduct(1, 1, base, fakeDb), (e) => e.code === 'DUPLICATE_PRODUCT');
      await assert.rejects(() => productService.updateProduct(1, 99, base, fakeDb), (e) => e.code === 'NOT_FOUND');
    } finally {
      restore();
    }
  });

  it('refuses to switch off decimals while stock is fractional', async () => {
    const restore = stubRepo({
      findByIdForUpdate: async () => ({ id: 1, name: 'Rice', stock_qty: 12.5 }),
      findConflict: async () => null,
    });
    try {
      await assert.rejects(
        () => productService.updateProduct(1, 1, base, fakeDb),
        (e) => e.code === 'FRACTIONAL_QTY_NOT_ALLOWED'
      );
    } finally {
      restore();
    }
  });

  it('only lets owners and managers edit, and validates selling price against MRP', async () => {
    const restore = stubRepo({
      findByIdForUpdate: async () => ({ id: 1, name: 'Sugar', stock_qty: 0 }),
      findConflict: async () => null,
      update: async (s, id, data) => ({ id, ...data }),
    });
    const app = createApp();
    const server = app.listen(0);
    const { port } = server.address();
    const put = (token, body) =>
      new Promise((resolve, reject) => {
        const req = http.request(
          `http://127.0.0.1:${port}/api/v1/products/1`,
          { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } },
          (res) => {
            let b = '';
            res.on('data', (c) => (b += c));
            res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b) }));
          }
        );
        req.on('error', reject);
        req.end(JSON.stringify(body));
      });
    const good = {
      sku: 'SUGAR-1KG', name: 'Sugar 1kg', hsnCode: '1701', gstRate: 5, unitType: 'PACK',
      mrp: 65, sellingPrice: 60, costPrice: 55,
    };
    setDb({ client: { config: { client: 'pg' } }, transaction: async (fn) => fn({}) });
    try {
      const cashier = signToken({ id: 3, store_id: 1, role: 'CASHIER', email: 'c@x.in' });
      const owner = signToken({ id: 1, store_id: 1, role: 'OWNER', email: 'o@x.in' });
      assert.equal((await put(cashier, good)).status, 403);
      const overMrp = await put(owner, { ...good, sellingPrice: 70 });
      assert.equal(overMrp.status, 400);
      const ok = await put(owner, good);
      assert.equal(ok.status, 200);
      assert.equal(ok.body.data.name, 'Sugar 1kg');
      assert.equal(ok.body.data.hsn_code, '1701');
    } finally {
      server.close();
      restore();
    }
  });
});
