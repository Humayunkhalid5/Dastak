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
router.get('/companies/:id', asyncHandler(controller.getCompany));

module.exports = router;
