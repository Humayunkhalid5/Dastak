const router = require('express').Router();
const controller = require('../controllers/aiController');
const knowledge = require('../controllers/aiKnowledgeController');
const assist = require('../controllers/aiAssistController');
const privacy = require('../controllers/aiPrivacyController');
const { protect, requireApprovedCompany } = require('../middleware/authMiddleware');
const { asyncHandler } = require('../utils/http');

router.use('/ai', protect, requireApprovedCompany);
router.get('/ai/settings', asyncHandler(controller.getSettings));
router.put('/ai/settings', require('../controllers/teamController').requireTeamRole('owner', 'manager'), asyncHandler(controller.updateSettings));
router.get('/ai/status', asyncHandler(controller.getStatus));
router.patch('/ai/status', asyncHandler(controller.updateStatus));
router.get('/ai/analytics', asyncHandler(controller.analytics));

// Knowledge base (Phase 3)
router.get('/ai/knowledge', asyncHandler(knowledge.listKnowledge));
router.post('/ai/knowledge', asyncHandler(knowledge.createKnowledge));
router.post('/ai/knowledge/files', asyncHandler(knowledge.uploadKnowledgeFile));
router.post('/ai/knowledge/resync', asyncHandler(knowledge.resync));
router.put('/ai/knowledge/:id', asyncHandler(knowledge.updateKnowledge));
router.delete('/ai/knowledge/:id', asyncHandler(knowledge.deleteKnowledge));
router.get('/ai/gaps', asyncHandler(knowledge.listGaps));
router.post('/ai/gaps/:id/answer', asyncHandler(knowledge.answerGap));
router.post('/ai/gaps/:id/dismiss', asyncHandler(knowledge.dismissGap));
router.post('/ai/messages/:messageId/correct', asyncHandler(knowledge.correctMessage));
router.post('/ai/test', asyncHandler(knowledge.testAssistant));

// Staff writing help and digest (Phase 4)
router.post('/ai/write/service-description', asyncHandler(assist.writeServiceDescription));
router.get('/ai/digest', asyncHandler(assist.digestPreview));

// Privacy (Phase 5.8)
router.get('/ai/data/export', asyncHandler(privacy.exportData));
router.post('/ai/data/erase', asyncHandler(privacy.eraseData));

module.exports = router;
