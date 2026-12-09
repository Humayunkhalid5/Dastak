// WhatsApp Cloud API channel (Phase 5.9).
//
// Inbound: Meta calls POST /api/webhooks/whatsapp. We check the
// X-Hub-Signature-256 header against WHATSAPP_APP_SECRET, map the business
// phone number id to a Dastak company, find or create the customer (by their
// WhatsApp number) and an inquiry chat, store the message and hand it to the
// AI assistant exactly like a web chat message.
//
// Outbound: every company-side message (staff, AI, away/handoff notices) on a
// WhatsApp chat is sent back through the Graph API. Without
// WHATSAPP_ACCESS_TOKEN nothing is sent and the message is marked "skipped".
//
// Cost: this module only sends free-form replies inside the 24-hour customer
// service window (no templates). Meta's pricing changed on 2026-10-01 and
// service replies may now be billed per message beyond a free monthly
// allowance; check Meta's current rate card for Pakistan before going live.
const crypto = require('crypto');
const logger = require('../utils/logger');

const GRAPH = 'https://graph.facebook.com';

function config(env = process.env) {
  return {
    verifyToken: env.WHATSAPP_VERIFY_TOKEN || '',
    appSecret: env.WHATSAPP_APP_SECRET || '',
    accessToken: env.WHATSAPP_ACCESS_TOKEN || '',
    graphVersion: env.WHATSAPP_GRAPH_VERSION || 'v23.0',
  };
}

const configured = () => Boolean(config().appSecret && config().verifyToken);

/** Constant-time check of Meta's sha256=<hex> signature over the raw body. */
function validSignature(rawBody, header, secret = config().appSecret) {
  if (!secret || !header || !Buffer.isBuffer(rawBody)) return false;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(String(header));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Flatten a webhook payload into the text messages it carries. */
function parseInbound(payload) {
  const out = [];
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const phoneNumberId = value.metadata?.phone_number_id;
      const names = new Map((value.contacts || []).map((contact) => [contact.wa_id, contact.profile?.name]));
      for (const message of value.messages || []) {
        let text = '';
        if (message.type === 'text') text = message.text?.body || '';
        else if (message.type === 'button') text = message.button?.text || '';
        else if (message.type === 'interactive') text = message.interactive?.button_reply?.title || message.interactive?.list_reply?.title || '';
        else text = `[Customer sent a ${message.type || 'message'} on WhatsApp]`;
        if (!text.trim() || !message.from || !phoneNumberId) continue;
        out.push({ phoneNumberId, waId: message.from, name: names.get(message.from) || '', id: message.id, text: text.trim().slice(0, 2000), at: message.timestamp ? new Date(Number(message.timestamp) * 1000) : new Date() });
      }
    }
  }
  return out;
}

async function customerFor(waId, name) {
  const User = require('../models/User');
  const email = `wa-${waId}@whatsapp.dastak.invalid`;
  let user = await User.findOne({ email });
  if (!user) {
    const { hashPassword } = require('../utils/passwords');
    // Random unusable password: the customer can claim the account later via reset.
    user = await User.create({ name: name || `WhatsApp +${waId}`, email, phone: `+${waId}`, password: await hashPassword(crypto.randomBytes(24).toString('hex')), role: 'customer' });
  }
  return user;
}

async function conversationFor(company, customer, waId) {
  const Booking = require('../models/Booking');
  let booking = await Booking.findOne({ company: company._id, customer: customer._id, channel: 'whatsapp', 'serviceSnapshot.name': 'General company inquiry', status: 'Pending' }).sort({ createdAt: -1 });
  if (booking) return { booking, created: false };
  booking = await Booking.create({
    reference: `DST-WA-${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    customer: customer._id, company: company._id, channel: 'whatsapp', whatsappWaId: waId,
    serviceSnapshot: { name: 'General company inquiry', category: 'Inquiry', price: 0 },
    customerName: customer.name, customerPhone: customer.phone, customerEmail: '',
    vehicle: { label: 'WhatsApp inquiry' },
    pricing: { serviceTotal: 0, materialsTotal: 0, tax: 0, finalTotal: 0 },
    status: 'Pending',
    statusHistory: [{ status: 'Pending', at: new Date(), byRole: 'customer', note: 'Customer wrote on WhatsApp.' }],
    scheduledAt: new Date(), location: company.city || 'Pakistan', paymentMethod: 'cash',
  });
  return { booking, created: true };
}

/** Store one inbound message and run the normal chat hooks. Returns the message or null (duplicate/unknown number). */
async function handleInbound(item) {
  const Company = require('../models/Company');
  const ChatMessage = require('../models/ChatMessage');
  const company = await Company.findOne({ 'whatsapp.phoneNumberId': item.phoneNumberId, 'whatsapp.enabled': true, approvalStatus: 'approved' });
  if (!company) { logger.warn({ phoneNumberId: item.phoneNumberId }, 'whatsapp message for an unknown number'); return null; }
  if (item.id && await ChatMessage.exists({ externalId: item.id })) return null;
  const customer = await customerFor(item.waId, item.name);
  const { booking, created } = await conversationFor(company, customer, item.waId);
  let message;
  try {
    message = await ChatMessage.create({ booking: booking._id, company: company._id, customer: customer._id, sender: customer._id, senderRole: 'customer', text: item.text, channel: 'whatsapp', externalId: item.id });
  } catch (error) {
    if (error.code === 11000) return null; // retried webhook raced us
    throw error;
  }
  const Booking = require('../models/Booking');
  await Booking.updateOne({ _id: booking._id }, { $set: { updatedAt: new Date() } });
  const { broadcastBooking } = require('../socket');
  const aiChat = require('../ai/chatAgent');
  if (created) broadcastBooking(booking, 'booking:created');
  aiChat.broadcastMessage?.(message);
  await aiChat.onCustomerMessage({ booking, message }).catch((error) => logger.error({ err: error.message }, 'whatsapp ai hook failed'));
  return message;
}

let transport = async ({ url, body, token }) => {
  const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error?.message || `WhatsApp send failed (${response.status})`);
  return data;
};

/** Send a company-side message to the customer if its chat is a WhatsApp chat. */
async function deliver(message) {
  if (!configured() && !config().accessToken) return null; // WhatsApp not set up at all
  const Booking = require('../models/Booking');
  const Company = require('../models/Company');
  const ChatMessage = require('../models/ChatMessage');
  const booking = await Booking.findById(message.booking).select('channel whatsappWaId company').lean();
  if (!booking || booking.channel !== 'whatsapp' || !booking.whatsappWaId) return null;
  const mark = (delivery) => ChatMessage.updateOne({ _id: message._id }, { $set: { channel: 'whatsapp', delivery: { ...delivery, at: new Date() } } });
  const { accessToken, graphVersion } = config();
  const company = await Company.findById(booking.company).select('whatsapp').lean();
  if (!accessToken || !company?.whatsapp?.phoneNumberId) { await mark({ status: 'skipped', error: 'WHATSAPP_ACCESS_TOKEN or phone number id not set' }); return null; }
  let text = message.text || '';
  if (message.attachment?.kind) text = `${text}${text ? ' ' : ''}(${message.attachment.kind === 'image' ? 'Photo' : 'Voice note'}: open the Dastak app to view it.)`;
  if (message.bookingDraft?.serviceName) text += `\n\nTo confirm ${message.bookingDraft.serviceName}, reply "yes" and our team will book it for you.`;
  try {
    const result = await transport({
      url: `${GRAPH}/${graphVersion}/${company.whatsapp.phoneNumberId}/messages`, token: accessToken,
      body: { messaging_product: 'whatsapp', recipient_type: 'individual', to: booking.whatsappWaId, type: 'text', text: { preview_url: false, body: text.slice(0, 4096) } },
    });
    await ChatMessage.updateOne({ _id: message._id }, { $set: { channel: 'whatsapp', externalId: result?.messages?.[0]?.id, delivery: { status: 'sent', at: new Date() } } });
    return result;
  } catch (error) {
    logger.error({ err: error.message, messageId: String(message._id) }, 'whatsapp send failed');
    await mark({ status: 'failed', error: error.message.slice(0, 300) });
    return null;
  }
}

// ------------------------------------------------------------------ HTTP handlers
function verify(req, res) {
  const { verifyToken } = config();
  if (verifyToken && req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === verifyToken) {
    return res.status(200).type('text/plain').send(String(req.query['hub.challenge'] || ''));
  }
  return res.sendStatus(403);
}

async function receive(req, res) {
  if (!configured()) return res.status(503).json({ message: 'WhatsApp is not configured on this server' });
  if (!validSignature(req.body, req.get('x-hub-signature-256'))) return res.sendStatus(401);
  let payload;
  try { payload = JSON.parse(req.body.toString('utf8')); } catch { return res.sendStatus(400); }
  const items = parseInbound(payload);
  // Meta retries anything that is not a fast 200, so answer first.
  res.sendStatus(200);
  for (const item of items) {
    await handleInbound(item).catch((error) => logger.error({ err: error.message }, 'whatsapp inbound failed'));
  }
  return undefined;
}

module.exports = { config, configured, validSignature, parseInbound, handleInbound, deliver, verify, receive, _setTransport: (fn) => { transport = fn; } };
