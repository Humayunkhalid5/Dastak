const router = require('express').Router();
const controller = require('../controllers/chatController');
const assist = require('../controllers/aiAssistController');
const { protect, requireRole, requireApprovedCompany } = require('../middleware/authMiddleware');
const { asyncHandler } = require('../utils/http');

router.use('/chats', protect, requireRole('customer', 'company'));
router.get('/chats/conversations', asyncHandler(controller.getConversations));
router.post('/chats/company/:companyId/start', asyncHandler(controller.startCompanyConversation));
router.get('/chats/:bookingId/messages', asyncHandler(controller.getChatMessages));
router.post('/chats/:bookingId/messages', asyncHandler(controller.sendChatMessage));
router.post('/chats/messages/:messageId/feedback', asyncHandler(controller.messageFeedback));
router.get('/chats/:bookingId/ai-state', asyncHandler(controller.getAiState));
router.post('/chats/:bookingId/handoff', asyncHandler(controller.requestHandoff));
router.post('/chats/:bookingId/handoff/resolve', asyncHandler(controller.resolveHandoff));
router.post('/chats/:bookingId/ai/pause', asyncHandler(controller.pauseAi));
router.post('/chats/:bookingId/ai/resume', asyncHandler(controller.resumeAi));
router.post('/chats/:bookingId/suggest-reply', requireRole('company'), requireApprovedCompany, asyncHandler(assist.suggestReply));
router.get('/chats/:bookingId/summary', requireRole('company'), requireApprovedCompany, asyncHandler(assist.chatSummary));

module.exports = router;
