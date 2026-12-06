const router = require('express').Router();
const team = require('../controllers/teamController');
const { protect, requireApprovedCompany } = require('../middleware/authMiddleware');
const { rateLimit } = require('../middleware/rateLimit');
const { asyncHandler } = require('../utils/http');

// Public invite pages (the token is the secret).
router.get('/team/invites/:token/public', rateLimit({ windowMs: 15 * 60_000, max: 60, scope: 'invite' }), asyncHandler(team.viewInvite));
router.post('/team/invites/:token/accept', rateLimit({ windowMs: 15 * 60_000, max: 20, scope: 'invite' }), asyncHandler(team.acceptInvite));

const company = [protect, requireApprovedCompany];
const managers = [...company, team.requireTeamRole('owner', 'manager')];
router.get('/team', ...company, asyncHandler(team.list));
router.post('/team/invites', ...managers, asyncHandler(team.createInvite));
router.delete('/team/invites/:id', ...managers, asyncHandler(team.revokeInvite));
router.patch('/team/members/:id', ...managers, asyncHandler(team.updateMember));
router.patch('/team/me/duty', ...company, asyncHandler(team.setMyDuty));
router.post('/chats/:bookingId/assign', ...company, asyncHandler(team.assignChat));

// Phase 6 predictive insights (forecast, reorder, at-risk bookings, review themes).
router.get('/insights', ...company, asyncHandler(require('../controllers/insightsController').getInsights));

module.exports = router;
