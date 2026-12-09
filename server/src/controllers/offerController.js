// Custom offers: a business makes a special option and price for one customer
// (from the chat), the customer books it like any service, and the Raast QR is
// for exactly that price.
const crypto = require('crypto');
const mongoose = require('mongoose');
const CustomOffer = require('../models/CustomOffer');
const Booking = require('../models/Booking');
const Service = require('../models/Service');
const ChatMessage = require('../models/ChatMessage');
const { createNotification } = require('./notificationController');

const money = (value) => Math.round(Number(value) * 100) / 100;
const fail = (status, message) => { const error = new Error(message); error.status = status; throw error; };
const companyIdOf = (req) => req.user.company?._id || req.user.company;

/** What the customer sees: never the staff member who made it. */
function view(offer) {
  const expired = offer.status === 'open' && new Date(offer.expiresAt) < new Date();
  return {
    _id: offer._id,
    reference: offer.reference,
    company: offer.company,
    title: offer.title,
    details: offer.details,
    quantity: offer.quantity,
    unit: offer.unit,
    price: offer.price,
    status: expired ? 'expired' : offer.status,
    booking: offer.booking,
    expiresAt: offer.expiresAt,
    createdAt: offer.createdAt,
  };
}

function validate(body) {
  const title = typeof body.title === 'string' ? body.title.trim().replace(/\s+/g, ' ') : '';
  if (title.length < 3 || title.length > 120) fail(400, 'Give the offer a name of 3 to 120 characters');
  const details = typeof body.details === 'string' ? body.details.trim() : '';
  if (details.length > 1000) fail(400, 'Keep the details under 1,000 characters');
  const price = money(body.price);
  if (!Number.isFinite(price) || price < 1 || price > 10_000_000) fail(400, 'Enter a price between PKR 1 and PKR 10,000,000');
  if (!/^\d+(\.\d{1,2})?$/.test(String(body.price).trim())) fail(400, 'Enter the price as a number, with at most 2 decimals');
  const quantity = body.quantity === undefined || body.quantity === '' ? 1 : Number(body.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) fail(400, 'Quantity must be a whole number from 1 to 999');
  const unit = typeof body.unit === 'string' ? body.unit.trim() : '';
  if (unit.length > 40) fail(400, 'Keep the unit under 40 characters (for example "metre")');
  const validDays = body.validDays === undefined || body.validDays === '' ? 7 : Number(body.validDays);
  if (!Number.isInteger(validDays) || validDays < 1 || validDays > 30) fail(400, 'An offer can stay open for 1 to 30 days');
  return { title, details, price, quantity, unit, validDays };
}

/** Business: make an offer in a chat. */
exports.create = async (req, res) => {
  const companyId = companyIdOf(req);
  const { conversationId, serviceId } = req.body || {};
  if (!mongoose.isValidObjectId(conversationId)) fail(400, 'Open the customer\'s chat to make an offer');
  const conversation = await Booking.findOne({ _id: conversationId, company: companyId }).select('customer customerName company').lean();
  if (!conversation?.customer) fail(404, 'Conversation not found');
  const fields = validate(req.body || {});
  let basedOn = null;
  if (serviceId) {
    if (!mongoose.isValidObjectId(serviceId)) fail(400, 'Choose one of your services');
    basedOn = await Service.findOne({ _id: serviceId, company: companyId }).select('_id').lean();
    if (!basedOn) fail(400, 'Choose one of your services');
  }
  const offer = await CustomOffer.create({
    reference: `OFR-${new Date().getFullYear()}-${crypto.randomInt(100000, 999999)}`,
    company: companyId,
    customer: conversation.customer,
    conversation: conversation._id,
    basedOn: basedOn?._id || null,
    title: fields.title,
    details: fields.details,
    quantity: fields.quantity,
    unit: fields.unit,
    price: fields.price,
    expiresAt: new Date(Date.now() + fields.validDays * 86_400_000),
    createdBy: req.user._id,
  });
  const amount = `PKR ${fields.price.toLocaleString('en-PK', { maximumFractionDigits: 2 })}`;
  const message = await ChatMessage.create({
    booking: conversation._id,
    company: companyId,
    customer: conversation.customer,
    sender: req.user._id,
    senderRole: 'company',
    text: `Special offer for you: ${fields.title}${fields.quantity > 1 || fields.unit ? ` (${fields.quantity}${fields.unit ? ` ${fields.unit}` : ''})` : ''}, ${amount}.`,
    offer: offer._id,
  });
  await Booking.updateOne({ _id: conversation._id }, { $set: { updatedAt: new Date() } });
  const io = req.app.get('io');
  const payload = { ...message.toObject(), offer: view(offer) };
  if (io) {
    io.to(`booking:${conversation._id}`).emit('chat:message', payload);
    io.to(`company:${companyId}`).emit('chat:message', payload);
    io.to(`customer:${conversation.customer}`).emit('chat:message', payload);
  }
  await createNotification({ recipientUser: conversation.customer, title: 'Special offer', message: `${fields.title}: ${amount}. Open the chat to book it.`, type: 'booking', referenceId: offer.reference, link: '/customer/chat', io });
  return res.status(201).json({ offer: view(offer), message: payload });
};

/** Business: offers it has made, newest first. */
exports.list = async (req, res) => {
  const offers = await CustomOffer.find({ company: companyIdOf(req) }).sort({ createdAt: -1 }).limit(200).populate('customer', 'name').lean();
  return res.json({ offers: offers.map((offer) => ({ ...view(offer), customerName: offer.customer?.name || '' })) });
};

/** Business: take back an offer the customer has not booked yet. */
exports.withdraw = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) fail(400, 'Invalid offer');
  const offer = await CustomOffer.findOneAndUpdate({ _id: req.params.id, company: companyIdOf(req), status: 'open' }, { $set: { status: 'withdrawn' } }, { new: true });
  if (!offer) fail(409, 'Only an open offer can be withdrawn');
  const io = req.app.get('io');
  if (io) io.to(`customer:${offer.customer}`).emit('offer:updated', view(offer));
  return res.json({ offer: view(offer) });
};

/** Customer: open offers from one business (shown on the booking form). */
exports.mine = async (req, res) => {
  const filter = { customer: req.user._id, status: 'open', expiresAt: { $gt: new Date() } };
  if (req.query.companyId) {
    const Company = require('../models/Company');
    const id = String(req.query.companyId);
    const company = await Company.findOne(mongoose.isValidObjectId(id) ? { _id: id } : { slug: id }).select('_id').lean();
    if (!company) return res.json({ offers: [] });
    filter.company = company._id;
  }
  const offers = await CustomOffer.find(filter).sort({ createdAt: -1 }).limit(50).lean();
  return res.json({ offers: offers.map(view) });
};

/**
 * Used by booking creation: checks the offers are this customer's, from this
 * business and still open, and reserves them so they cannot be booked twice.
 * Returns the reserved offers; call release() if the booking then fails.
 */
async function reserve(offerIds, { customerId, companyId }) {
  const reserved = [];
  for (const id of offerIds) {
    // eslint-disable-next-line no-await-in-loop
    const offer = mongoose.isValidObjectId(id) ? await CustomOffer.findOneAndUpdate(
      { _id: id, customer: customerId, company: companyId, status: 'open', expiresAt: { $gt: new Date() } },
      { $set: { status: 'booked' } },
      { new: true },
    ) : null;
    if (!offer) {
      await release(reserved);
      fail(409, 'That special offer is no longer open. Ask the business in chat for a new one');
    }
    reserved.push(offer);
  }
  return reserved;
}

/** Read-only check that the offers can be booked by this customer. */
async function findOpen(offerIds, { customerId, companyId }) {
  const valid = offerIds.filter((id) => mongoose.isValidObjectId(id));
  const offers = valid.length === offerIds.length
    ? await CustomOffer.find({ _id: { $in: valid }, customer: customerId, company: companyId, status: 'open', expiresAt: { $gt: new Date() } }).lean()
    : [];
  if (offers.length !== offerIds.length) fail(409, 'That special offer is no longer open. Ask the business in chat for a new one');
  return offers;
}

async function release(offers) {
  if (offers.length) await CustomOffer.updateMany({ _id: { $in: offers.map((offer) => offer._id) }, booking: null }, { $set: { status: 'open' } });
}

exports.reserve = reserve;
exports.findOpen = findOpen;
exports.release = release;
exports.view = view;
