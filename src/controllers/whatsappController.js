const crypto = require('crypto');
const env = require('../config/env');
const { AppError } = require('../utils/errors');
const { parsePositiveInt, parseNonEmptyString } = require('../utils/validation');
const whatsappRepo = require('../repositories/whatsappRepository');
const whatsappService = require('../services/whatsappService');

function verifyMetaSignature(req) {
  const appSecret = env.whatsapp.appSecret;
  // Fail closed: without a secret the request cannot be verified. Unsigned webhooks are only
  // accepted when explicitly enabled for local development (never in production).
  if (!appSecret) return env.whatsapp.allowUnsignedWebhooks === true;

  const signatureHeader = req.headers['x-hub-signature-256'];
  if (!signatureHeader || !req.rawBody) return false;

  const expected =
    'sha256=' + crypto.createHmac('sha256', appSecret).update(req.rawBody).digest('hex');

  const sigBuf = Buffer.from(String(signatureHeader));
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

function verifyWebhook(req, res) {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === env.whatsapp.verifyToken) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
}

async function handleWebhook(req, res) {
  if (!verifyMetaSignature(req)) {
    return res.status(401).json({
      success: false,
      error: { code: 'INVALID_SIGNATURE', message: 'Invalid X-Hub-Signature-256 header' },
    });
  }

  res.status(200).send('EVENT_RECEIVED');

  setImmediate(() => {
    whatsappService.processWebhookPayload(req.body).catch((err) => {
      console.error('[Grocery WhatsApp Webhook Error]', err);
    });
  });
}

async function listWhatsappUsers(req, res) {
  const storeId = req.auth.storeId;
  const data = await whatsappRepo.listUsers(storeId);
  res.json({ success: true, data });
}

async function registerWhatsappUser(req, res) {
  const storeId = req.auth.storeId;
  const rawPhone = parseNonEmptyString(req.body?.phoneE164, 'phoneE164');
  const cleanDigits = whatsappRepo.normalizePhone(rawPhone);
  if (cleanDigits.length < 10 || cleanDigits.length > 15) {
    throw new AppError(
      'phoneE164 must contain 10 to 15 digits including country code (e.g. 918468087211)',
      400,
      'VALIDATION_ERROR'
    );
  }

  const data = await whatsappRepo.registerUser({
    storeId,
    phoneE164: cleanDigits,
    displayName: req.body?.displayName ? String(req.body.displayName).trim() : null,
    role: req.body?.role ? String(req.body.role).trim().toUpperCase() : 'CASHIER',
  });

  res.status(201).json({ success: true, data });
}

module.exports = {
  verifyMetaSignature,
  verifyWebhook,
  handleWebhook,
  listWhatsappUsers,
  registerWhatsappUser,
};
