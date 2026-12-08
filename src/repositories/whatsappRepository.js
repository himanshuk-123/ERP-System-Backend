const { getDb, table, insertOne } = require('../config/db');
const { AppError } = require('../utils/errors');

const ALLOWED_WHATSAPP_ROLES = ['OWNER', 'MANAGER', 'CASHIER'];

function normalizePhone(phone) {
  return String(phone || '').replace(/[^\d]/g, '');
}

function isDuplicateKeyError(err) {
  const code = err && (err.code || (err.number !== undefined ? String(err.number) : null));
  return code === '23505' || code === '2627' || code === '2601';
}

class WhatsappRepository {
  async listUsers(storeId, dbOrTrx = getDb()) {
    return table(dbOrTrx, 'whatsapp_users').where({ store_id: storeId }).orderBy('id', 'asc');
  }

  async findActiveUserByPhone(phone, dbOrTrx = getDb()) {
    const clean = normalizePhone(phone);
    if (!clean) return null;
    return table(dbOrTrx, 'whatsapp_users').where({ phone_e164: clean, is_active: true }).first();
  }

  /**
   * Registers (or updates) a WhatsApp number for a store. A number that already belongs to
   * another store is never moved: that store's owner must remove it first.
   */
  async registerUser({ storeId, phoneE164, displayName, role = 'OWNER' }, dbOrTrx = getDb()) {
    const clean = normalizePhone(phoneE164);
    const cleanRole = String(role || 'OWNER').trim().toUpperCase();
    if (!ALLOWED_WHATSAPP_ROLES.includes(cleanRole)) {
      throw new AppError(
        `Invalid role "${role}". Allowed: ${ALLOWED_WHATSAPP_ROLES.join(', ')}`,
        400,
        'VALIDATION_ERROR'
      );
    }

    const existing = await table(dbOrTrx, 'whatsapp_users').where({ phone_e164: clean }).first();

    if (existing) {
      if (Number(existing.store_id) !== Number(storeId)) {
        throw new AppError(
          'This WhatsApp number is already linked to another store. It must be removed there first.',
          409,
          'PHONE_IN_USE'
        );
      }
      await table(dbOrTrx, 'whatsapp_users')
        .where({ id: existing.id })
        .update({
          display_name: displayName || existing.display_name,
          role: cleanRole,
          is_active: true,
        });
      return table(dbOrTrx, 'whatsapp_users').where({ id: existing.id }).first();
    }

    return insertOne(dbOrTrx, 'whatsapp_users', {
      store_id: storeId,
      phone_e164: clean,
      display_name: displayName || null,
      role: cleanRole,
      is_active: true,
    });
  }

  async createSession({ phoneE164, storeId, intent, draftPayload, expiresAt }, dbOrTrx = getDb()) {
    const clean = normalizePhone(phoneE164);
    return insertOne(dbOrTrx, 'whatsapp_sessions', {
      phone_e164: clean,
      store_id: storeId,
      intent,
      draft_payload: JSON.stringify(draftPayload),
      status: 'PENDING_CONFIRM',
      expires_at: expiresAt,
    });
  }

  async findPendingSession(phoneE164, sessionId = null, dbOrTrx = getDb()) {
    const clean = normalizePhone(phoneE164);
    const query = table(dbOrTrx, 'whatsapp_sessions')
      .where({ phone_e164: clean, status: 'PENDING_CONFIRM' })
      .andWhere('expires_at', '>', new Date());

    if (sessionId) query.andWhere({ id: Number(sessionId) });
    return query.orderBy('id', 'desc').first();
  }

  /**
   * Atomically moves a session from PENDING_CONFIRM to PROCESSING. Returns true only for the
   * one caller that wins, so a double tap or a re-delivered webhook cannot post twice.
   */
  async claimSession(id, dbOrTrx = getDb()) {
    const affected = await table(dbOrTrx, 'whatsapp_sessions')
      .where({ id, status: 'PENDING_CONFIRM' })
      .update({ status: 'PROCESSING' });
    const count = Array.isArray(affected) ? affected.length : Number(affected);
    return count === 1;
  }

  async updateSessionStatus(id, status, dbOrTrx = getDb()) {
    await table(dbOrTrx, 'whatsapp_sessions').where({ id }).update({ status });
    return table(dbOrTrx, 'whatsapp_sessions').where({ id }).first();
  }

  /**
   * Records an inbound WhatsApp message id. Returns false when the id was already seen
   * (Meta re-delivers webhooks), so the caller can skip it.
   */
  async markInboundMessage(messageId, phoneE164, dbOrTrx = getDb()) {
    if (!messageId) return true;
    try {
      await table(dbOrTrx, 'whatsapp_inbound_messages').insert({
        wa_message_id: String(messageId).slice(0, 128),
        phone_e164: normalizePhone(phoneE164),
      });
      return true;
    } catch (err) {
      if (isDuplicateKeyError(err)) return false;
      throw err;
    }
  }
}

module.exports = new WhatsappRepository();
module.exports.normalizePhone = normalizePhone;
module.exports.isDuplicateKeyError = isDuplicateKeyError;
module.exports.ALLOWED_WHATSAPP_ROLES = ALLOWED_WHATSAPP_ROLES;
