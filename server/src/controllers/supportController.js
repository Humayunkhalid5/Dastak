const SupportRequest = require('../models/SupportRequest');
const { broadcastPlatform } = require('../socket');


exports.createSupportRequest = async (req, res) => {
  const { normalizeEmail, personNameProblem } = require('../utils/credentials');
  const name = String(req.body.name || req.user?.name || '').trim().slice(0, 80);
  const email = normalizeEmail(String(req.body.email || req.user?.email || '')) || '';
  const message = String(req.body.message || '').trim();
  if (message.length > 5000) return res.status(400).json({ message: 'Keep your message under 5,000 characters' });
  const topic = String(req.body.topic || 'General inquiry').trim().slice(0, 60);
  // The contact form no longer asks for a topic.
  const subject = String(req.body.subject || `Message from ${name || 'a visitor'}`).trim().slice(0, 160);
  if (!req.user && (personNameProblem(name) || !email)) return res.status(400).json({ message: 'Enter your name and a valid email address' });
  if (message.length < 10) return res.status(400).json({ message: 'Tell us a little more — at least 10 characters' });
  const request = await SupportRequest.create({ createdBy: req.user?._id || null, contactName: name, contactEmail: email, topic, subject, message });
  broadcastPlatform('support');
  return res.status(201).json({ request: { _id: request._id, status: request.status, createdAt: request.createdAt } });
};
