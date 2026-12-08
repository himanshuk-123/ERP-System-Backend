const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { AppError } = require('../utils/errors');

function requireAuth(req, _res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return next(new AppError('Authentication required (Bearer token)', 401, 'UNAUTHORIZED'));
  }

  const token = header.slice(7).trim();
  try {
    const decoded = jwt.verify(token, env.jwtSecret);
    req.auth = {
      userId: Number(decoded.sub),
      storeId: Number(decoded.storeId),
      role: String(decoded.role || 'CASHIER').toUpperCase(),
      email: decoded.email,
    };
    return next();
  } catch {
    return next(new AppError('Invalid or expired session token', 401, 'UNAUTHORIZED'));
  }
}

function requireRole(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.auth || !allowedRoles.includes(req.auth.role)) {
      return next(
        new AppError(
          `Forbidden: requires one of [${allowedRoles.join(', ')}]`,
          403,
          'FORBIDDEN'
        )
      );
    }
    return next();
  };
}

module.exports = { requireAuth, requireRole };
