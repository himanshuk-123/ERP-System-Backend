const authService = require('../services/authService');

async function registerStore(req, res) {
  const data = await authService.registerStore(req.body);
  res.status(201).json({ success: true, data });
}

async function login(req, res) {
  const data = await authService.login(req.body);
  res.json({ success: true, data });
}

async function getMe(req, res) {
  const data = await authService.getMe({
    userId: req.auth.userId,
    storeId: req.auth.storeId,
  });
  res.json({ success: true, data });
}

async function addStaff(req, res) {
  const data = await authService.addStaff({
    ...req.body,
    storeId: req.auth.storeId,
  });
  res.status(201).json({ success: true, data });
}

module.exports = {
  registerStore,
  login,
  getMe,
  addStaff,
};
