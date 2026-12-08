const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { getDb } = require('../config/db');
const { AppError } = require('../utils/errors');
const { parseNonEmptyString } = require('../utils/validation');
const { seedStoreDefaults } = require('../database/storeDefaults');
const authRepo = require('../repositories/authRepository');
const whatsappRepo = require('../repositories/whatsappRepository');

const ALLOWED_STAFF_ROLES = ['OWNER', 'MANAGER', 'CASHIER'];

function sanitizeUser(user) {
  if (!user) return null;
  const { password_hash: _pw, ...safe } = user;
  return safe;
}

function signToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      storeId: user.store_id,
      role: user.role,
      email: user.email,
    },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn }
  );
}

class AuthService {
  /**
   * Self-serve multi-business onboarding:
   * Creates a brand-new grocery store, its OWNER user, default Chart of Accounts,
   * default categories, and optional WhatsApp phone registration in one transaction.
   */
  async registerStore(payload, db = getDb()) {
    const storeName = parseNonEmptyString(payload.storeName, 'storeName');
    const ownerName = parseNonEmptyString(payload.ownerName, 'ownerName');
    const email = parseNonEmptyString(payload.email, 'email').toLowerCase();
    const password = parseNonEmptyString(payload.password, 'password');

    if (password.length < 6) {
      throw new AppError('password must be at least 6 characters', 400, 'VALIDATION_ERROR');
    }

    const passwordHash = await bcrypt.hash(password, 10);

    return db.transaction(async (trx) => {
      const existing = await authRepo.findUserByEmail(email, trx);
      if (existing) {
        throw new AppError('An account with this email already exists', 409, 'EMAIL_EXISTS');
      }

      const store = await authRepo.createStore(
        {
          name: storeName,
          gstin: payload.gstin ? String(payload.gstin).trim() : null,
          fssai_no: payload.fssaiNo ? String(payload.fssaiNo).trim() : null,
          phone: payload.phone ? String(payload.phone).trim() : null,
          address: payload.address ? String(payload.address).trim() : null,
        },
        trx
      );

      await seedStoreDefaults(store.id, trx);

      const user = await authRepo.createUser(
        {
          store_id: store.id,
          name: ownerName,
          email,
          phone: payload.phone ? String(payload.phone).trim() : null,
          password_hash: passwordHash,
          role: 'OWNER',
          is_active: true,
        },
        trx
      );

      if (payload.whatsappPhone && String(payload.whatsappPhone).trim()) {
        const cleanDigits = whatsappRepo.normalizePhone(payload.whatsappPhone);
        if (cleanDigits.length >= 10 && cleanDigits.length <= 15) {
          await whatsappRepo.registerUser(
            {
              storeId: store.id,
              phoneE164: cleanDigits,
              displayName: ownerName,
              role: 'OWNER',
            },
            trx
          );
        }
      }

      const token = signToken(user);
      return { token, user: sanitizeUser(user), store };
    });
  }

  async login({ email, password }, db = getDb()) {
    const cleanEmail = parseNonEmptyString(email, 'email').toLowerCase();
    const cleanPassword = parseNonEmptyString(password, 'password');

    const user = await authRepo.findUserByEmail(cleanEmail, db);
    if (!user || !user.is_active) {
      throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
    }

    const matches = await bcrypt.compare(cleanPassword, user.password_hash);
    if (!matches) {
      throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
    }

    const store = await authRepo.findStoreById(user.store_id, db);
    const token = signToken(user);
    return { token, user: sanitizeUser(user), store };
  }

  async getMe({ userId, storeId }, db = getDb()) {
    const [user, store, staff] = await Promise.all([
      authRepo.findUserById(userId, db),
      authRepo.findStoreById(storeId, db),
      authRepo.listStoreUsers(storeId, db),
    ]);
    if (!user) throw new AppError('User not found', 404, 'NOT_FOUND');
    return { user: sanitizeUser(user), store, staff };
  }

  async addStaff({ storeId, name, email, password, phone, role = 'CASHIER' }, db = getDb()) {
    const cleanName = parseNonEmptyString(name, 'name');
    const cleanEmail = parseNonEmptyString(email, 'email').toLowerCase();
    const cleanPassword = parseNonEmptyString(password, 'password');
    const cleanRole = String(role || 'CASHIER').trim().toUpperCase();

    if (!ALLOWED_STAFF_ROLES.includes(cleanRole)) {
      throw new AppError(
        `Invalid role "${role}". Allowed: ${ALLOWED_STAFF_ROLES.join(', ')}`,
        400,
        'VALIDATION_ERROR'
      );
    }
    if (cleanPassword.length < 6) {
      throw new AppError('password must be at least 6 characters', 400, 'VALIDATION_ERROR');
    }

    const existing = await authRepo.findUserByEmail(cleanEmail, db);
    if (existing) {
      throw new AppError('An account with this email already exists', 409, 'EMAIL_EXISTS');
    }

    const passwordHash = await bcrypt.hash(cleanPassword, 10);
    const created = await authRepo.createUser(
      {
        store_id: storeId,
        name: cleanName,
        email: cleanEmail,
        phone: phone ? String(phone).trim() : null,
        password_hash: passwordHash,
        role: cleanRole,
        is_active: true,
      },
      db
    );

    return sanitizeUser(created);
  }
}

module.exports = new AuthService();
module.exports.signToken = signToken;
