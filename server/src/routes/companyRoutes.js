const router = require('express').Router();
const controller = require('../controllers/companyController');
const { protect, requireApprovedCompany } = require('../middleware/authMiddleware');
const { asyncHandler } = require('../utils/http');

router.get('/companies', asyncHandler(controller.getCompanies));
router.get('/cities', asyncHandler(controller.getCities));
router.get('/business-categories', asyncHandler(controller.getBusinessCategories));
router.get('/company/dashboard', protect, requireApprovedCompany, asyncHandler(controller.getCompanyDashboard));
router.put('/company/settings', protect, requireApprovedCompany, asyncHandler(controller.updateCompanySettings));
// Dastak plan invoices (Phase 5.4): owners and managers only.
const billing = require('../controllers/billingController');
const { requireTeamRole } = require('../controllers/teamController');
const payout = require('../controllers/payoutController');
router.get('/company/payouts', protect, requireApprovedCompany, requireTeamRole('owner', 'manager'), asyncHandler(payout.companySummary));
router.put('/company/payout-account', protect, requireApprovedCompany, requireTeamRole('owner'), asyncHandler(payout.updatePayoutAccount));
router.get('/company/billing/invoices', protect, requireApprovedCompany, requireTeamRole('owner', 'manager'), asyncHandler(billing.companyList));
router.get('/company/billing/invoices/:id/pdf', protect, requireApprovedCompany, requireTeamRole('owner', 'manager'), asyncHandler(billing.companyPdf));
// Raast payments for this business's own bookings: it approves or rejects them.
const raastPayments = require('../controllers/raastPaymentController');
router.get('/company/payment-checks', protect, requireApprovedCompany, requireTeamRole('owner', 'manager'), asyncHandler(raastPayments.companyQueue));
router.get('/company/payment-checks/:bookingId/tid-check', protect, requireApprovedCompany, requireTeamRole('owner', 'manager'), asyncHandler(raastPayments.companyTidCheck));
router.post('/company/payment-checks/:bookingId/approve', protect, requireApprovedCompany, requireTeamRole('owner', 'manager'), asyncHandler(raastPayments.companyApprove));
router.post('/company/payment-checks/:bookingId/reject', protect, requireApprovedCompany, requireTeamRole('owner', 'manager'), asyncHandler(raastPayments.companyReject));
router.get('/companies/:id', asyncHandler(controller.getCompany));

// Custom offers: a special option and price for one customer, made from the chat.
const offers = require('../controllers/offerController');
const { requireRole } = require('../middleware/authMiddleware');
router.get('/company/offers', protect, requireApprovedCompany, asyncHandler(offers.list));
router.post('/company/offers', protect, requireApprovedCompany, asyncHandler(offers.create));
router.post('/company/offers/:id/withdraw', protect, requireApprovedCompany, asyncHandler(offers.withdraw));
router.get('/offers', protect, requireRole('customer'), asyncHandler(offers.mine));

// Turns map coordinates into a street address for "Use my location" (OpenStreetMap, free).
router.get('/geo/reverse', protect, asyncHandler(require('../controllers/geoController').reverse));

module.exports = router;
