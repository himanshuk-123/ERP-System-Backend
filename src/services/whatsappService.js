const Decimal = require('decimal.js');
const env = require('../config/env');
const productRepo = require('../repositories/productRepository');
const partyRepo = require('../repositories/partyRepository');
const posSaleRepo = require('../repositories/posSaleRepository');
const whatsappRepo = require('../repositories/whatsappRepository');
const reportService = require('./reportService');
const posSaleService = require('./posSaleService');
const wastageService = require('./wastageService');
const { calculatePosLine } = require('./pricingService');
const defaultClient = require('./whatsappClient');
const { AppError } = require('../utils/errors');
const { todayLocal } = require('../utils/dates');

const MANAGER_ROLES = ['OWNER', 'MANAGER'];

function formatMoney(val) {
  return `₹${Number(val || 0).toFixed(2)}`;
}

function formatYmd(val) {
  return String(val || '').slice(0, 10);
}

/**
 * Parses grocery POS commands like:
 * - "bill 1.25 kg rice"
 * - "bill 2 milk to Ananya"
 * - "bill 0.5 kg tomato by upi"
 */
function parseGroceryBillCommand(text) {
  const clean = text.trim();
  const match = /^bill\s+(\d+(?:\.\d+)?)\s+(?:(kgs?|grams?|g|liters?|litres?|l|ml|packs?|pcs?|pieces?)\s+)?(.+)$/i.exec(
    clean
  );
  if (!match) return null;

  const qty = Number(match[1]);
  let rest = match[3].trim();
  let paymentMode = 'CASH';
  let customerQuery = null;

  const payMatch = /\b(?:by|via)\s+(cash|upi|card|credit)\s*$/i.exec(rest);
  if (payMatch) {
    paymentMode = payMatch[1].toUpperCase();
    rest = rest.slice(0, payMatch.index).trim();
  }

  const toMatch = /\bto\s+(.+)$/i.exec(rest);
  if (toMatch) {
    customerQuery = toMatch[1].trim();
    rest = rest.slice(0, toMatch.index).trim();
  }

  return { qty, itemQuery: rest.trim(), customerQuery, paymentMode };
}

/**
 * Parses wastage commands like:
 * - "wastage 1.5 kg tomato reason Bruised"
 * - "wastage 2 milk"
 */
function parseWastageCommand(text) {
  const clean = text.trim();
  const match = /^wastage\s+(\d+(?:\.\d+)?)\s+(?:(kgs?|grams?|g|liters?|litres?|l|ml|packs?|pcs?|pieces?)\s+)?(.+)$/i.exec(
    clean
  );
  if (!match) return null;

  const qty = Number(match[1]);
  let rest = match[3].trim();
  let reason = 'Spoiled / Damaged';

  const reasonMatch = /\breason\s+(.+)$/i.exec(rest);
  if (reasonMatch) {
    reason = reasonMatch[1].trim();
    rest = rest.slice(0, reasonMatch.index).trim();
  }

  return { qty, itemQuery: rest.trim(), reason };
}

class WhatsappService {
  constructor(client = defaultClient) {
    this.client = client;
  }

  async processWebhookPayload(body) {
    const entries = Array.isArray(body?.entry) ? body.entry : [];
    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const messages = Array.isArray(change?.value?.messages) ? change.value.messages : [];
        for (const msg of messages) {
          await this.handleIncomingMessage(msg);
        }
      }
    }
  }

  async handleIncomingMessage(msg) {
    const from = whatsappRepo.normalizePhone(msg?.from);
    if (!from) return;

    // Meta re-delivers webhooks; handle each message id once.
    if (msg?.id && !(await whatsappRepo.markInboundMessage(msg.id, from))) return;

    const user = await whatsappRepo.findActiveUserByPhone(from);
    if (!user) {
      await this.client.sendTextMessage({
        to: from,
        text:
          `🛒 Welcome to *FreshBasket Grocery ERP*.\n` +
          `Your number is not registered with any store.\n` +
          `Ask your store owner to add it in the ERP settings.`,
      });
      return;
    }

    const storeId = user.store_id || env.whatsapp.defaultStoreId;
    const role = String(user.role || 'CASHIER').toUpperCase();
    const isManager = MANAGER_ROLES.includes(role);
    const ctx = { from, storeId, role, isManager };

    try {
      if (msg.type === 'interactive' && msg.interactive?.button_reply?.id) {
        const replyId = String(msg.interactive.button_reply.id);
        const sessionId = Number(replyId.split(':')[1]);
        if (replyId.startsWith('confirm:') && sessionId) {
          await this.confirmPendingSession({ ...ctx, sessionId });
          return;
        }
        if (replyId.startsWith('cancel:') && sessionId) {
          await this.cancelPendingSession({ from, sessionId });
          return;
        }
      }

      const rawText = msg?.text?.body ? msg.text.body.trim() : '';
      if (!rawText) {
        await this.client.sendTextMessage({
          to: from,
          text: 'Please send a text command. Reply *help* to see Grocery ERP commands.',
        });
        return;
      }

      const lower = rawText.toLowerCase();

      if (['hi', 'hello', 'help', 'menu', 'start'].includes(lower)) {
        await this.sendHelpMenu(from, user);
        return;
      }
      if (lower === 'confirm' || lower === 'yes') {
        await this.confirmPendingSession(ctx);
        return;
      }
      if (lower === 'cancel' || lower === 'no') {
        await this.cancelPendingSession({ from });
        return;
      }
      if (lower.startsWith('stock ')) {
        await this.handleStockLookup({ from, storeId, query: rawText.slice(6).trim() });
        return;
      }
      if (lower.startsWith('expiry') || lower.startsWith('expiring')) {
        const m = /(\d+)/.exec(lower);
        const days = Math.min(m ? Number(m[1]) : 30, 365);
        await this.handleExpiring({ from, storeId, days });
        return;
      }
      if (lower === 'low stock' || lower === 'lowstock' || lower === 'reorder') {
        await this.handleLowStock({ from, storeId });
        return;
      }
      if (lower === 'summary' || lower === 'sales' || lower === 'trial balance') {
        this.requireManager(ctx, 'view the sales summary');
        await this.handleSummary({ from, storeId });
        return;
      }
      if (lower.startsWith('bill ')) {
        await this.handleBillDraft({ from, storeId, text: rawText });
        return;
      }
      if (lower.startsWith('wastage ')) {
        this.requireManager(ctx, 'record wastage');
        await this.handleWastageDraft({ from, storeId, text: rawText });
        return;
      }

      await this.client.sendTextMessage({
        to: from,
        text: `Sorry, I didn't understand that.\nReply *help* to see Grocery POS commands.`,
      });
    } catch (err) {
      // Only business-rule messages go back to the user; internal errors stay in the server log.
      if (!(err instanceof AppError) || err.statusCode >= 500) {
        console.error('[Grocery WhatsApp] Command failed:', err);
      }
      const text =
        err instanceof AppError && err.statusCode < 500
          ? `⚠️ ${err.message}`
          : '⚠️ Something went wrong. Please try again or use the ERP screen.';
      await this.client.sendTextMessage({ to: from, text });
    }
  }

  requireManager(ctx, action) {
    if (!ctx.isManager) {
      throw new AppError(`Only an owner or manager can ${action}.`, 403, 'FORBIDDEN');
    }
  }

  async sendHelpMenu(to, user) {
    await this.client.sendTextMessage({
      to,
      text:
        `🛒 *FreshBasket Grocery ERP* (${user.display_name || user.role})\n\n` +
        `Commands:\n` +
        `• *stock rice* — Check stock, MRP & selling price\n` +
        `• *expiring 30* — Perishable lots expiring soon\n` +
        `• *low stock* — Items needing reorder\n` +
        `• *summary* — POS sales, MRP savings & Trial Balance (owner/manager)\n` +
        `• *bill 1.25 kg rice* — Quick loose/weight POS bill\n` +
        `• *bill 2 milk to Ananya by upi* — Bill with loyalty\n` +
        `• *wastage 1.5 kg tomato reason Bruised* — Log spoilage (owner/manager)`,
    });
  }

  async handleStockLookup({ from, storeId, query }) {
    const items = await productRepo.list({ storeId, search: query });
    if (items.length === 0) {
      await this.client.sendTextMessage({ to: from, text: `No grocery items matching *"${query}"*.` });
      return;
    }

    const lines = [];
    for (const p of items.slice(0, 5)) {
      lines.push(`*${p.name}* (${p.category_name || 'Grocery'})`);
      lines.push(
        `Stock: *${p.stock_qty} ${p.unit_type}* | Sell: *${formatMoney(p.selling_price)}* (MRP ${formatMoney(p.mrp)})`
      );
      if (p.barcode) lines.push(`Barcode: \`${p.barcode}\``);
      lines.push('');
    }
    await this.client.sendTextMessage({ to: from, text: lines.join('\n').trim() });
  }

  async handleExpiring({ from, storeId, days }) {
    const lots = await reportService.getExpiringLots({ storeId, days });
    if (lots.length === 0) {
      await this.client.sendTextMessage({
        to: from,
        text: `✅ No perishable lots expiring within *${days} days*.`,
      });
      return;
    }
    const lines = [`⚠️ *Perishables Expiring (Next ${days} Days):*`, ''];
    for (const l of lots.slice(0, 10)) {
      lines.push(
        `• *${l.product_name}* | Lot \`${l.lot_code}\` | Exp ${formatYmd(l.expiry_date)} | ${l.qty_available} ${l.unit_type}`
      );
    }
    await this.client.sendTextMessage({ to: from, text: lines.join('\n') });
  }

  async handleLowStock({ from, storeId }) {
    const rows = await reportService.getLowStock(storeId);
    if (rows.length === 0) {
      await this.client.sendTextMessage({ to: from, text: '✅ All grocery items are well stocked.' });
      return;
    }
    const lines = ['📦 *Low-Stock Reorder List:*', ''];
    for (const r of rows.slice(0, 10)) {
      lines.push(`• *${r.name}*: ${r.stock_qty} ${r.unit_type} (Reorder at ${r.reorder_level})`);
    }
    await this.client.sendTextMessage({ to: from, text: lines.join('\n') });
  }

  async handleSummary({ from, storeId }) {
    const [sales, trial] = await Promise.all([
      posSaleRepo.list(storeId),
      reportService.getTrialBalance(storeId),
    ]);
    const totalSales = sales.reduce((s, r) => s + Number(r.grand_total || 0), 0);
    const totalSavings = sales.reduce((s, r) => s + Number(r.total_savings || 0), 0);
    const totalDr = trial.reduce((s, r) => s + Number(r.total_debit || 0), 0);
    const totalCr = trial.reduce((s, r) => s + Number(r.total_credit || 0), 0);
    const balanced = Math.abs(totalDr - totalCr) < 0.01;

    await this.client.sendTextMessage({
      to: from,
      text:
        `📊 *FreshBasket Store Summary*\n\n` +
        `• POS Bills: *${sales.length}*\n` +
        `• Total Sales: *${formatMoney(totalSales)}* (MRP Savings: ${formatMoney(totalSavings)})\n` +
        `• Trial Balance: *${formatMoney(totalDr)}* Dr / *${formatMoney(totalCr)}* Cr (${
          balanced ? '✅ Balanced' : '❌ Unbalanced'
        })`,
    });
  }

  async handleBillDraft({ from, storeId, text }) {
    const parsed = parseGroceryBillCommand(text);
    if (!parsed || !parsed.itemQuery) {
      await this.client.sendTextMessage({
        to: from,
        text: 'Format: *bill <qty> [kg|pack] <item> [to <customer>] [by cash|upi]*\nExample: *bill 1.25 kg rice*',
      });
      return;
    }

    const products = await productRepo.list({ storeId, search: parsed.itemQuery });
    if (products.length === 0) {
      await this.client.sendTextMessage({
        to: from,
        text: `No grocery item found matching *"${parsed.itemQuery}"*.`,
      });
      return;
    }
    const product = products[0];

    const qtyDec = new Decimal(parsed.qty);
    if (!product.allow_decimal_qty && !qtyDec.isInteger()) {
      await this.client.sendTextMessage({
        to: from,
        text: `❌ *${product.name}* (${product.unit_type}) requires whole numbers (e.g., 1, 2).`,
      });
      return;
    }

    if (new Decimal(product.stock_qty).lt(qtyDec)) {
      await this.client.sendTextMessage({
        to: from,
        text: `❌ Insufficient stock for *${product.name}*. Available: *${product.stock_qty} ${product.unit_type}*.`,
      });
      return;
    }

    let customer = null;
    if (parsed.customerQuery) {
      const matches = await partyRepo.list({
        storeId,
        type: 'CUSTOMER',
        search: parsed.customerQuery,
      });
      if (matches.length === 0) {
        await this.client.sendTextMessage({
          to: from,
          text: `No customer found matching *"${parsed.customerQuery}"*.`,
        });
        return;
      }
      customer = matches[0];
    } else if (parsed.paymentMode === 'CREDIT') {
      await this.client.sendTextMessage({
        to: from,
        text: '❌ CREDIT bills require a customer name, e.g. *bill 2 milk to Ananya by credit*.',
      });
      return;
    }

    const draftPayload = {
      storeId,
      customerId: customer ? customer.id : null,
      billDate: todayLocal(),
      paymentMode: parsed.paymentMode,
      items: [{ productId: product.id, qty: parsed.qty, discountPct: 0 }],
    };

    const previewCalc = calculatePosLine({
      qty: parsed.qty,
      mrp: product.mrp,
      unitPrice: product.selling_price,
      discountPct: 0,
      gstRate: product.gst_rate,
    });

    const session = await whatsappRepo.createSession({
      phoneE164: from,
      storeId,
      intent: 'CREATE_POS_SALE',
      draftPayload,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    });

    const preview =
      `🧾 *Draft POS Bill*\n` +
      `Customer: *${customer ? customer.name : 'Walk-in Customer'}*\n` +
      `Item: *${product.name}*\n` +
      `Qty: *${parsed.qty} ${product.unit_type}* | Mode: *${parsed.paymentMode}*\n` +
      `MRP Savings: *${formatMoney(previewCalc.mrpSavings)}*\n` +
      `Total (incl. ${formatMoney(previewCalc.taxAmount)} GST @ ${product.gst_rate}%): *${formatMoney(
        previewCalc.lineTotal
      )}*\n\n` +
      `Tap *Confirm* to complete checkout:`;

    await this.client.sendConfirmButtons({
      to: from,
      bodyText: preview,
      confirmId: `confirm:${session.id}`,
      cancelId: `cancel:${session.id}`,
      confirmTitle: '✅ Confirm Bill',
      cancelTitle: '❌ Cancel',
    });
  }

  async handleWastageDraft({ from, storeId, text }) {
    const parsed = parseWastageCommand(text);
    if (!parsed || !parsed.itemQuery) {
      await this.client.sendTextMessage({
        to: from,
        text: 'Format: *wastage <qty> [kg|pack] <item> [reason <text>]*\nExample: *wastage 1.5 kg tomato reason Bruised*',
      });
      return;
    }

    const products = await productRepo.list({ storeId, search: parsed.itemQuery });
    if (products.length === 0) {
      await this.client.sendTextMessage({
        to: from,
        text: `No grocery item found matching *"${parsed.itemQuery}"*.`,
      });
      return;
    }
    const product = products[0];

    const session = await whatsappRepo.createSession({
      phoneE164: from,
      storeId,
      intent: 'RECORD_WASTAGE',
      draftPayload: {
        storeId,
        productId: product.id,
        productName: product.name,
        unitType: product.unit_type,
        qty: parsed.qty,
        reason: parsed.reason,
      },
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    });

    await this.client.sendConfirmButtons({
      to: from,
      bodyText:
        `🗑️ *Confirm Stock Wastage*\n` +
        `Item: *${product.name}*\n` +
        `Write Off: *${parsed.qty} ${product.unit_type}*\n` +
        `Reason: ${parsed.reason}`,
      confirmId: `confirm:${session.id}`,
      cancelId: `cancel:${session.id}`,
      confirmTitle: '✅ Confirm',
      cancelTitle: '❌ Cancel',
    });
  }

  async confirmPendingSession({ from, storeId, role, isManager, sessionId = null }) {
    const session = await whatsappRepo.findPendingSession(from, sessionId);
    if (!session || Number(session.store_id) !== Number(storeId)) {
      await this.client.sendTextMessage({
        to: from,
        text: 'No active pending draft found (or it expired after 10 minutes).',
      });
      return;
    }

    if (session.intent === 'RECORD_WASTAGE' && !isManager) {
      throw new AppError('Only an owner or manager can record wastage.', 403, 'FORBIDDEN');
    }

    // Exactly one confirmation wins, even if the button is tapped twice or the webhook is re-sent.
    const claimed = await whatsappRepo.claimSession(session.id);
    if (!claimed) {
      await this.client.sendTextMessage({ to: from, text: 'This draft was already processed.' });
      return;
    }

    const payload = JSON.parse(session.draft_payload);
    try {
      if (session.intent === 'RECORD_WASTAGE') {
        const res = await wastageService.recordWastage({ ...payload, storeId });
        await whatsappRepo.updateSessionStatus(session.id, 'CONFIRMED');
        await this.client.sendTextMessage({
          to: from,
          text:
            `✅ *Wastage Recorded!*\n` +
            `Item: *${res.productName}*\n` +
            `Remaining Stock: *${res.newStock}*\n` +
            `Loss Posted: *${formatMoney(res.lossAmount)}*`,
        });
        return;
      }

      const created = await posSaleService.createSale({ ...payload, storeId, role });
      await whatsappRepo.updateSessionStatus(session.id, 'CONFIRMED');

      await this.client.sendTextMessage({
        to: from,
        text:
          `✅ *POS Bill Completed!*\n` +
          `Bill No: *${created.bill_no}*\n` +
          `Customer: *${created.customer_name || 'Walk-in Customer'}*\n` +
          `MRP Savings: *${formatMoney(created.total_savings)}*\n` +
          `Total Paid: *${formatMoney(created.grand_total)}* (${created.payment_mode})`,
      });
    } catch (err) {
      await whatsappRepo.updateSessionStatus(session.id, 'FAILED');
      throw err;
    }
  }

  async cancelPendingSession({ from, sessionId = null }) {
    const session = await whatsappRepo.findPendingSession(from, sessionId);
    if (!session) {
      await this.client.sendTextMessage({ to: from, text: 'No pending draft to cancel.' });
      return;
    }
    await whatsappRepo.updateSessionStatus(session.id, 'CANCELLED');
    await this.client.sendTextMessage({
      to: from,
      text: '❌ Draft cancelled. Store stock was not changed.',
    });
  }
}

module.exports = new WhatsappService();
module.exports.WhatsappService = WhatsappService;
module.exports.parseGroceryBillCommand = parseGroceryBillCommand;
module.exports.parseWastageCommand = parseWastageCommand;
