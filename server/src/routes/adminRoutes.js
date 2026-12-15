const router = require('express').Router();
const controller = require('../controllers/adminController');
const { protectAdmin, requireRole } = require('../middleware/authMiddleware');
const { asyncHandler } = require('../utils/http');

router.post('/auth/login', asyncHandler(controller.adminLogin));
router.post('/auth/change-password', asyncHandler(controller.adminChangePassword));
router.post('/auth/logout', asyncHandler(controller.adminLogout));
router.use(protectAdmin, requireRole('super-admin'));
router.get('/auth/me', asyncHandler(controller.adminMe));
router.get('/overview', asyncHandler(controller.overview));
router.get('/traffic', (req, res) => res.json(require('../observability/traffic').snapshot({ io: req.app.get('io') })));
router.get('/companies', asyncHandler(controller.listCompanies));
router.get('/requests', asyncHandler(controller.listRequests));
router.get('/reviews', asyncHandler(controller.listReviews));
router.get('/companies/:id/document', asyncHandler(controller.getCompanyDocument));
router.patch('/companies/:id/status', asyncHandler(controller.setCompanyStatus));
router.patch('/companies/:id/listing', asyncHandler(controller.setCompanyListing));
router.get('/users', asyncHandler(controller.listUsers));
router.patch('/users/:id/status', asyncHandler(controller.setUserStatus));
router.patch('/users/:id/password', asyncHandler(controller.setUserPassword));
router.get('/bookings', asyncHandler(controller.listBookings));
router.get('/payments', asyncHandler(controller.listPayments));
router.get('/support', asyncHandler(controller.listSupport));
router.patch('/support/:id/status', asyncHandler(controller.setSupportStatus));
router.post('/support/:id/reply', asyncHandler(controller.replySupport));
router.put('/settings', asyncHandler(controller.updateAdminProfile));

// Raast payments, read-only: what waits at each business, the receipts ledger,
// and linking a bank alert that matched no booking. Businesses approve their own payments.
const raast = require('../controllers/raastPaymentController');
router.get('/payment-checks', asyncHandler(raast.adminQueue));
router.post('/payment-transcripts/:id/attach', asyncHandler(raast.adminAttachTranscript));
router.get('/payment-ledger', asyncHandler(raast.adminLedger));
const payout = require('../controllers/payoutController');
router.get('/payouts', asyncHandler(payout.adminSummary));
router.post('/payouts', asyncHandler(payout.adminRecordPayout));
router.put('/payouts/settings', asyncHandler(payout.adminSetCommission));
router.get('/payment-ledger/:id', asyncHandler(raast.adminLedgerEntry));

// AI console (Phase 5.5)
const ai = require('../controllers/adminAiController');
router.get('/ai/overview', asyncHandler(ai.overview));
router.patch('/ai/platform', asyncHandler(ai.setPlatform));
router.patch('/ai/companies/:id', asyncHandler(ai.setCompany));
router.get('/ai/safety', asyncHandler(ai.safetyQueue));
router.get('/ai/transcripts/:bookingId', asyncHandler(ai.transcript));
router.get('/ai/evals', asyncHandler(ai.evals));

// Trust & quality queue (Phase 6.7)
const trust = require('../controllers/trustController');
router.get('/trust', asyncHandler(trust.list));
router.post('/trust/decide', asyncHandler(trust.decide));

// Platform invoices (Phase 5.4)
const billing = require('../controllers/billingController');
router.get('/billing/invoices', asyncHandler(billing.adminList));
router.post('/billing/generate', asyncHandler(billing.adminGenerate));
router.post('/billing/invoices/:id/payment', asyncHandler(billing.adminRecordPayment));
router.post('/billing/invoices/:id/void', asyncHandler(billing.adminVoid));
router.get('/billing/invoices/:id/pdf', asyncHandler(billing.adminPdf));

module.exports = router;
