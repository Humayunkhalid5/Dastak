const Booking = require('../models/Booking');
const ChatMessage = require('../models/ChatMessage');
const Company = require('../models/Company');
const Service = require('../models/Service');
const AiConversationState = require('../models/AiConversationState');
const { broadcastBooking } = require('../socket');
const aiChat = require('../ai/chatAgent');
const logger = require('../utils/logger');

// The AI hooks must never break or slow down a chat message: errors are logged.
function safeHook(promise, context) {
  return Promise.resolve(promise).catch((error) => logger.error({ err: error.message, ...context }, 'ai chat hook failed'));
}

async function authorizedBooking(req, bookingId) {
  const filter = req.user.role === 'customer'
    ? { _id: bookingId, customer: req.user._id }
    : { _id: bookingId, company: req.user.company?._id || req.user.company };
  return Booking.findOne(filter);
}

exports.getConversations = async (req, res) => {
  const filter = req.user.role === 'customer' ? { customer: req.user._id } : { company: req.user.company?._id || req.user.company };
  // Most recent conversations first; older ones load with ?before=<ISO date> (Phase 5.11).
  const limit = Math.min(500, Math.max(1, Number.parseInt(req.query.limit, 10) || 200));
  const before = req.query.before ? new Date(String(req.query.before)) : null;
  if (before && !Number.isNaN(before.getTime())) filter.updatedAt = { $lt: before };
  const bookings = await Booking.find(filter).populate('company', 'name logo slug').sort({ updatedAt: -1 }).limit(limit + 1).lean();
  const hasMore = bookings.length > limit;
  if (hasMore) bookings.length = limit;
  // Two batched aggregations instead of two queries per booking: accounts with
  // thousands of bookings otherwise issue thousands of round trips.
  const bookingIds = bookings.map((booking) => booking._id);
  const [lastMessages, unreadCounts] = await Promise.all([
    ChatMessage.aggregate([
      { $match: { booking: { $in: bookingIds } } },
      { $sort: { booking: 1, createdAt: -1 } },
      { $group: { _id: '$booking', message: { $first: '$$ROOT' } } },
    ]),
    ChatMessage.aggregate([
      { $match: { booking: { $in: bookingIds }, senderRole: { $in: ChatMessage.unreadRolesFor(req.user.role) }, readAt: null } },
      { $group: { _id: '$booking', count: { $sum: 1 } } },
    ]),
  ]);
  const lastByBooking = new Map(lastMessages.map((row) => [String(row._id), row.message]));
  const unreadByBooking = new Map(unreadCounts.map((row) => [String(row._id), row.count]));
  // Company inbox: which chats the AI handed over or that are paused.
  const states = req.user.role === 'company'
    ? await AiConversationState.find({ booking: { $in: bookingIds }, mode: { $in: ['handoff_pending', 'paused', 'ai'] } }).select('booking mode').lean()
    : [];
  const modeByBooking = new Map(states.map((state) => [String(state.booking), state.mode]));
  const conversations = bookings.map((booking) => ({
    booking,
    ...(req.user.role === 'company' ? { aiMode: modeByBooking.get(String(booking._id)) || null } : {}),
    lastMessage: lastByBooking.has(String(booking._id)) ? aiChat.forViewer(lastByBooking.get(String(booking._id)), req.user.role) : null,
    unreadCount: unreadByBooking.get(String(booking._id)) || 0,
  }));
  return res.json({ conversations, hasMore, nextBefore: hasMore ? bookings[bookings.length - 1].updatedAt : null });
};

exports.startCompanyConversation = async (req, res) => {
  if (req.user.role !== 'customer') return res.status(403).json({ message: 'Only clients can start company chats' });
  const identifier = req.params.companyId;
  const filter = require('mongoose').isValidObjectId(identifier) ? { _id: identifier } : { slug: String(identifier).toLowerCase() };
  const company = await Company.findOne({ ...filter, approvalStatus: 'approved' }).lean();
  if (!company) return res.status(404).json({ message: 'Approved company not found' });

  let booking = await Booking.findOne({
    customer: req.user._id,
    company: company._id,
    'serviceSnapshot.name': 'General company inquiry',
    status: 'Pending',
  }).sort({ createdAt: -1 });

  let created = false;
  if (!booking) {
    const service = await Service.findOne({ company: company._id, status: 'Active' }).sort({ name: 1 }).lean();
    booking = await Booking.create({
      reference: `DST-CHAT-${Date.now().toString(36).toUpperCase()}`,
      customer: req.user._id,
      company: company._id,
      service: service?._id || null,
      serviceSnapshot: {
        name: 'General company inquiry',
        category: 'Inquiry',
        price: 0,
      },
      customerName: req.user.name,
      customerPhone: req.user.phone || '',
      customerEmail: req.user.email || '',
      vehicle: { label: 'Client inquiry' },
      pricing: { serviceTotal: 0, materialsTotal: 0, tax: 0, finalTotal: 0 },
      status: 'Pending',
      statusHistory: [{ status: 'Pending', at: new Date(), byRole: 'customer', note: 'Client started a company chat inquiry.' }],
      scheduledAt: new Date(),
      location: req.user.address || req.user.city || company.city || 'Pakistan',
      paymentMethod: 'cash',
    });
    created = true;
  }

  if (created) broadcastBooking(booking, 'booking:created');
  return res.status(201).json({ booking });
};

exports.getChatMessages = async (req, res) => {
  const booking = await authorizedBooking(req, req.params.bookingId);
  if (!booking) return res.status(404).json({ message: 'Conversation not found' });
  await ChatMessage.updateMany({ booking: booking._id, senderRole: { $in: ChatMessage.unreadRolesFor(req.user.role) }, readAt: null }, { $set: { readAt: new Date() } });
  const messages = await ChatMessage.find({ booking: booking._id }).populate('sender', 'name avatar role').populate('offer').sort({ createdAt: 1 }).lean();
  const { view } = require('./offerController');
  return res.json({ booking, messages: messages.map((message) => aiChat.forViewer(message.offer?._id ? { ...message, offer: view(message.offer) } : message, req.user.role)) });
};

exports.sendChatMessage = async (req, res) => {
  const booking = await authorizedBooking(req, req.params.bookingId);
  if (!booking || !booking.customer) return res.status(404).json({ message: 'Conversation not found' });
  const text = String(req.body.text || req.body.message || '').trim();
  if (text.length > 2000) return res.status(400).json({ message: 'Keep a message under 2,000 characters' });
  // A photo or a voice note, sent as a data URL and stored like other uploads.
  let attachment;
  if (req.body.image || req.body.audio) {
    if (req.body.image && req.body.audio) return res.status(400).json({ message: 'Send one photo or one voice note at a time' });
    const { validateChatImage, validateVoiceNote } = require('../utils/uploads');
    const { storeUpload } = require('../utils/storage');
    const parsed = req.body.image ? validateChatImage(req.body.image) : validateVoiceNote(req.body.audio);
    const seconds = Number(req.body.durationSeconds);
    if (req.body.audio && Number.isFinite(seconds) && seconds > 180) return res.status(400).json({ message: 'Voice notes can be up to 3 minutes' });
    attachment = {
      kind: req.body.image ? 'image' : 'audio',
      url: await storeUpload(parsed, req.body.image ? 'chat-photos' : 'voice-notes'),
      mimeType: parsed.mimeType,
      size: parsed.size,
      ...(req.body.audio && Number.isFinite(seconds) && seconds > 0 ? { durationSeconds: Math.round(seconds) } : {}),
    };
  }
  if (!text && !attachment) return res.status(400).json({ message: 'Message cannot be empty' });
  const message = await ChatMessage.create({
    booking: booking._id,
    company: booking.company,
    customer: booking.customer,
    sender: req.user._id,
    senderRole: req.user.role,
    text,
    ...(attachment ? { attachment } : {}),
  });
  await Booking.updateOne({ _id: booking._id }, { $set: { updatedAt: new Date() } });
  const io = req.app.get('io');
  if (io) {
    // A portal shell is subscribed at account level, while an open chat is
    // subscribed at booking level. Send to both so unread badges and open
    // conversations stay current without a page refresh.
    io.to(`booking:${booking._id}`).emit('chat:message', message);
    io.to(`company:${booking.company}`).emit('chat:message', message);
    io.to(`customer:${booking.customer}`).emit('chat:message', message);
  }
  // Customer message → maybe schedule an AI/away reply; staff message → human takeover.
  if (req.user.role === 'customer') await safeHook(aiChat.onCustomerMessage({ booking, message }), { bookingId: String(booking._id) });
  else await safeHook(aiChat.onHumanMessage({ booking, message, userId: req.user._id }), { bookingId: String(booking._id) });
  return res.status(201).json({ message });
};

// ------------------------------------------------------------------ AI controls
exports.getAiState = async (req, res) => {
  const booking = await authorizedBooking(req, req.params.bookingId);
  if (!booking) return res.status(404).json({ message: 'Conversation not found' });
  const state = await aiChat.loadState(booking);
  const company = await Company.findById(booking.company).select('name owner approvalStatus aiSettings plan.aiSuspended').lean();
  const body = { state: await aiChat.stateView(state, company, req.user.role) };
  // Staff see whether AI writing help (Suggest a reply) may run, so the chat can
  // disable the button instead of failing on every click. Without an AI key it
  // still drafts from the company's own data; only a Dastak pause turns it off.
  if (req.user.role === 'company') body.writingHelp = require('../ai/platformSwitch').companyAiAllowed(company);
  return res.json(body);
};

exports.requestHandoff = async (req, res) => {
  if (req.user.role !== 'customer') return res.status(403).json({ message: 'Only the customer can ask for a person' });
  const booking = await authorizedBooking(req, req.params.bookingId);
  if (!booking) return res.status(404).json({ message: 'Conversation not found' });
  const state = await aiChat.requestHandoff({ booking, reason: 'customer_request', summary: String(req.body?.summary || '').slice(0, 300), by: 'customer' });
  const company = await Company.findById(booking.company).select('name owner approvalStatus aiSettings').lean();
  return res.status(201).json({ state: await aiChat.stateView(state, company, 'customer') });
};

function companyControl(type) {
  return async (req, res) => {
    if (req.user.role !== 'company') return res.status(403).json({ message: 'Company account required' });
    const booking = await authorizedBooking(req, req.params.bookingId);
    if (!booking) return res.status(404).json({ message: 'Conversation not found' });
    const { state, company } = await aiChat.controlConversation({ booking, type, userId: req.user._id });
    return res.json({ state: await aiChat.stateView(state, company, 'company') });
  };
}
exports.pauseAi = companyControl('pause');
exports.resumeAi = companyControl('resume');
exports.resolveHandoff = companyControl('resolve_handoff');

exports.messageFeedback = async (req, res) => {
  if (req.user.role !== 'company') return res.status(403).json({ message: 'Company account required' });
  const rating = req.body?.rating;
  if (!['up', 'down'].includes(rating)) return res.status(400).json({ message: 'rating must be "up" or "down"' });
  const companyId = req.user.company?._id || req.user.company;
  const message = await ChatMessage.findOneAndUpdate(
    { _id: req.params.messageId, company: companyId, senderRole: 'ai' },
    { $set: { feedback: { rating, reason: String(req.body?.reason || '').slice(0, 300), by: req.user._id, at: new Date() } } },
    { new: true },
  );
  if (!message) return res.status(404).json({ message: 'AI message not found' });
  return res.json({ message });
};
