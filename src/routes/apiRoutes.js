const express = require('express');
const { asyncHandler } = require('../utils/asyncHandler');
const { requireAuth, requireRole } = require('../middleware/auth');
const authController = require('../controllers/authController');
const masterController = require('../controllers/masterController');
const transactionController = require('../controllers/transactionController');
const reportController = require('../controllers/reportController');
const whatsappController = require('../controllers/whatsappController');
const paymentController = require('../controllers/paymentController');

const router = express.Router();

// Public Multi-Tenant Onboarding & Login
router.post('/auth/register-store', asyncHandler(authController.registerStore));
router.post('/auth/login', asyncHandler(authController.login));

// Public Meta WhatsApp Cloud API Webhooks (secured via verify token & X-Hub-Signature-256)
router.get('/webhooks/whatsapp', whatsappController.verifyWebhook);
router.post('/webhooks/whatsapp', whatsappController.handleWebhook);

// Protected Store-Scoped Routes (storeId strictly enforced from JWT)
router.use(requireAuth);

router.get('/auth/me', asyncHandler(authController.getMe));
router.post('/auth/staff', requireRole('OWNER'), asyncHandler(authController.addStaff));

// Categories & Grocery Products
router.get('/categories', asyncHandler(masterController.listCategories));
router.post('/categories', requireRole('OWNER', 'MANAGER'), asyncHandler(masterController.createCategory));
router.get('/products', asyncHandler(masterController.listProducts));
router.get('/products/barcode/:barcode', asyncHandler(masterController.getByBarcode));
router.post('/products', requireRole('OWNER', 'MANAGER'), asyncHandler(masterController.createProduct));
router.put('/products/:id', requireRole('OWNER', 'MANAGER'), asyncHandler(masterController.updateProduct));

// Customers (Loyalty) & Suppliers
router.get('/parties', asyncHandler(masterController.listParties));
router.post('/parties', asyncHandler(masterController.createParty));

// Retail POS Checkout
router.get('/pos-sales', asyncHandler(transactionController.listPosSales));
router.get('/pos-sales/:id', asyncHandler(transactionController.getPosSale));
router.post('/pos-sales', asyncHandler(transactionController.createPosSale));
router.post('/pos-sales/:id/returns', requireRole('OWNER', 'MANAGER'), asyncHandler(transactionController.createSaleReturn));
router.get('/sales-returns', asyncHandler(transactionController.listSaleReturns));

// Supplier Purchases & Wastage Write-Offs
router.get('/purchases', asyncHandler(transactionController.listPurchases));
router.get('/purchases/:id', asyncHandler(transactionController.getPurchase));
router.post('/purchases', requireRole('OWNER', 'MANAGER'), asyncHandler(transactionController.createPurchase));
router.post('/purchases/:id/returns', requireRole('OWNER', 'MANAGER'), asyncHandler(transactionController.createPurchaseReturn));
router.get('/purchase-returns', asyncHandler(transactionController.listPurchaseReturns));
router.get('/wastage', asyncHandler(transactionController.listWastage));
router.post('/wastage', requireRole('OWNER', 'MANAGER'), asyncHandler(transactionController.recordWastage));
router.get('/stock-adjustments', asyncHandler(transactionController.listStockAdjustments));
router.post('/stock-adjustments', requireRole('OWNER', 'MANAGER'), asyncHandler(transactionController.createStockAdjustment));

// Customer receipts (against credit bills) & supplier payments
router.get('/payments', asyncHandler(paymentController.listPayments));
router.post('/payments/customer-receipts', asyncHandler(paymentController.recordCustomerReceipt));
router.post('/payments/supplier-payments', requireRole('OWNER', 'MANAGER'), asyncHandler(paymentController.recordSupplierPayment));

// Grocery & Accounting Reports
router.get('/reports/expiring-lots', asyncHandler(reportController.expiringLots));
router.get('/reports/low-stock', asyncHandler(reportController.lowStock));
router.get('/reports/wastage', asyncHandler(reportController.wastageLog));
router.get('/reports/trial-balance', requireRole('OWNER', 'MANAGER'), asyncHandler(reportController.trialBalance));

// Authorized WhatsApp Users for this Store
router.get('/whatsapp/users', asyncHandler(whatsappController.listWhatsappUsers));
router.post('/whatsapp/users', requireRole('OWNER'), asyncHandler(whatsappController.registerWhatsappUser));

module.exports = router;
