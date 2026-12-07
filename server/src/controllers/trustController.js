// Trust & quality queue for the Super Admin (Phase 6.7).
const { z } = require('zod');
const mongoose = require('mongoose');
const TrustFlag = require('../models/TrustFlag');
const Review = require('../models/Review');
const AuditEvent = require('../models/AuditEvent');
const { scan } = require('../ml/trustSignals');

const MAX_ROWS = 300;

const decideSchema = z.object({
  key: z.string().regex(/^[a-z_]+:(Review|Company|User):[a-f0-9]{24}$/, 'Unknown flag'),
  decision: z.enum(['dismissed', 'actioned']),
  note: z.string().trim().max(300).default(''),
  hideReview: z.boolean().default(false),
});

exports.list = async (req, res) => {
  const days = Math.min(Math.max(Number.parseInt(req.query.days, 10) || 30, 1), 180);
  const [flags, decisions] = await Promise.all([scan({ days }), TrustFlag.find().select('key decision note updatedAt').lean()]);
  const decided = new Map(decisions.map((row) => [row.key, row]));
  const showAll = req.query.all === '1';
  const rows = flags.map((item) => ({ ...item, decision: decided.get(item.key) || null })).filter((item) => showAll || !item.decision);
  const counts = rows.reduce((sum, item) => ({ ...sum, [item.severity]: (sum[item.severity] || 0) + 1 }), {});
  // The page shows the most severe first; a very long queue is cut so the admin page stays fast.
  return res.json({ days, flags: rows.slice(0, MAX_ROWS), total: rows.length, counts, decidedTotal: decisions.length });
};

exports.decide = async (req, res) => {
  const parsed = decideSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message || 'Invalid decision' });
  const { key, decision, note, hideReview } = parsed.data;
  const [kind, targetType, targetId] = key.split(':');
  if (hideReview) {
    if (targetType !== 'Review') return res.status(400).json({ message: 'Only a review flag can hide a review' });
    const review = await Review.findByIdAndUpdate(targetId, { $set: { published: false } });
    if (!review) return res.status(404).json({ message: 'Review not found' });
  }
  const saved = await TrustFlag.findOneAndUpdate(
    { key },
    { $set: { kind, targetType, targetId, decision, note, decidedBy: req.user._id } },
    { upsert: true, new: true },
  );
  await AuditEvent.create({ actor: req.user._id, action: `trust.${decision}`, targetType, targetId: new mongoose.Types.ObjectId(targetId), reason: `${kind}${hideReview ? ' (review hidden)' : ''}${note ? `: ${note}` : ''}`, requestId: req.requestId });
  return res.json({ flag: saved });
};
