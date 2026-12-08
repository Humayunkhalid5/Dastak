const { Server } = require('socket.io');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const User = require('./models/User');
const Booking = require('./models/Booking');
const { getJwtSecret } = require('./config/security');
const { getRedis } = require('./config/redis');
const logger = require('./utils/logger');
const presence = require('./realtime/presence');
const { setIo } = require('./realtime/emit');

let io;
const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174')
  .split(',')
  .map((origin) => origin.trim());
const isAllowedOrigin = (origin) => allowedOrigins.includes(origin)
  || (process.env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1):51\d\d$/.test(String(origin || '')));

function cookieValue(header, name) {
  const pair = String(header || '').split(';').map((item) => item.trim()).find((item) => item.startsWith(`${name}=`));
  return pair ? decodeURIComponent(pair.slice(name.length + 1)) : null;
}

async function canAccessBooking(user, bookingId) {
  // Socket payloads are not run through the HTTP sanitizer: accept a plain id string only.
  if (typeof bookingId !== 'string' || !mongoose.isValidObjectId(bookingId)) return null;
  if (user.role === 'customer') return Booking.findOne({ _id: bookingId, customer: user._id }).populate('technician', 'name phone avatar status');
  if (user.role === 'company') return Booking.findOne({ _id: bookingId, company: user.company }).populate('technician', 'name phone avatar status');
  return null;
}

function initSocket(httpServer) {
  io = new Server(httpServer, {
    cors: {
      origin(origin, callback) {
        if (!origin || isAllowedOrigin(origin)) return callback(null, true);
        return callback(new Error('Origin is not allowed'));
      },
      credentials: true,
    },
  });

  // With Redis, rooms and broadcasts are shared by every API instance (and the
  // worker can emit to clients). The streams adapter rides out short Redis drops.
  const redis = getRedis();
  if (redis) {
    const { createAdapter } = require('@socket.io/redis-streams-adapter');
    io.adapter(createAdapter(redis, { streamName: `${process.env.QUEUE_PREFIX || 'dastak'}:socket.io` }));
    logger.info('socket.io using redis streams adapter');
  }

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token || cookieValue(socket.request.headers.cookie, 'dastak_session');
      const payload = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] });
      const user = await User.findById(payload.sub);
      if (!user || user.status !== 'active' || user.sessionVersion !== payload.sv) throw new Error('Invalid session');
      socket.user = user;
      next();
    } catch (error) {
      next(new Error('Authentication required'));
    }
  });

  setIo(io);

  io.on('connection', (socket) => {
    if (socket.user.role === 'company' && socket.user.company) {
      const companyId = String(socket.user.company?._id || socket.user.company);
      socket.join(`company:${companyId}`);
      // Presence: any open workspace tab counts as "the team is online".
      const announce = async () => io.to(`company:${companyId}`).emit('presence:update', { companyId, online: await presence.onlineCount(companyId) });
      if (socket.user.onDuty !== false) presence.touch(companyId, socket.id).then(announce).catch(() => {});
      // Off-duty team members (Phase 5.6) do not count as "the team is online".
      socket.on('presence:heartbeat', async () => {
        const onDuty = await User.exists({ _id: socket.user._id, onDuty: { $ne: false } }).catch(() => true);
        (onDuty ? presence.touch(companyId, socket.id) : presence.leave(companyId, socket.id)).catch(() => {});
      });
      socket.on('typing', async (bookingId) => {
        if (typeof bookingId !== 'string' || !mongoose.isValidObjectId(bookingId)) return;
        if (await Booking.exists({ _id: bookingId, company: companyId }).catch(() => null)) presence.markTyping(bookingId).catch(() => {});
      });
      socket.on('disconnect', () => { presence.leave(companyId, socket.id).then(announce).catch(() => {}); });
    }
    if (socket.user.role === 'customer') {
      socket.join(`customer:${socket.user._id}`);
      socket.join('marketplace');
    }
    if (socket.user.role === 'super-admin') {
      socket.join('super-admins');
      // Payment checks go to a person first while a Super Admin has the console open.
      adminSockets.add(socket.id);
      socket.on('disconnect', () => adminSockets.delete(socket.id));
    }
    socket.on('join-booking', async (bookingId) => {
      const booking = await canAccessBooking(socket.user, bookingId);
      if (!booking) return socket.emit('booking:error', { message: 'Booking not found' });
      socket.join(`booking:${booking._id}`);
      socket.emit('tracking:snapshot', {
        bookingId: booking._id,
        status: booking.status,
        tracking: { ...(booking.tracking?.toObject?.() || booking.tracking || {}), reference: booking.reference, location: booking.location },
        technician: booking.technician,
      });
    });
    socket.on('leave-booking', (bookingId) => { if (typeof bookingId === 'string') socket.leave(`booking:${bookingId}`); });
  });

  return io;
}

/** Super Admin console tabs open right now (this server process). */
const adminSockets = new Set();
function adminOnlineCount() { return adminSockets.size; }

/**
 * Live payment events. The business and the Super Admin get every detail
 * (amount, TID, channel, verifier, the bank alert); the customer gets the
 * state and amounts only.
 */
function broadcastPayment(booking, type, details = {}) {
  if (!io || !booking) return;
  const companyId = booking.company?._id || booking.company;
  const customerId = booking.customer?._id || booking.customer;
  const raast = booking.raast || {};
  const base = {
    type,
    bookingId: String(booking._id),
    reference: booking.reference,
    state: raast.state || null,
    paymentStatus: booking.paymentStatus,
    payableAmount: raast.payableAmount ?? null,
    expiresAt: raast.expiresAt || null,
    at: new Date().toISOString(),
  };
  const full = {
    ...base,
    customerName: booking.customerName,
    serviceName: booking.serviceSnapshot?.name,
    baseAmount: raast.baseAmount ?? null,
    receivedAmount: raast.receivedAmount ?? null,
    tid: raast.tid || raast.proof?.tid || null,
    channel: raast.channel || null,
    senderInfo: raast.senderInfo || null,
    verifiedByType: raast.verifiedByType || null,
    aiConfidence: raast.aiConfidence ?? null,
    aiReasoning: raast.aiReasoning || null,
    reviewReason: raast.reviewReason || null,
    rejectedReason: raast.rejectedReason || null,
    ...details,
  };
  if (companyId) io.to(`company:${companyId}`).emit('payment:event', full);
  io.to('super-admins').emit('payment:event', full);
  io.to('super-admins').emit('platform:updated', { type: 'payment', bookingId: base.bookingId });
  if (customerId) io.to(`customer:${customerId}`).emit('payment:event', base);
}

function broadcastTracking(booking) {
  if (io && booking) io.to(`booking:${booking._id}`).emit('tracking:update', { bookingId: booking._id, status: booking.status, tracking: booking.tracking });
}

function broadcastBooking(booking, event = 'booking:updated') {
  if (!io || !booking) return;
  const payload = { bookingId: String(booking._id), reference: booking.reference, status: booking.status };
  const companyId = booking.company?._id || booking.company;
  const customerId = booking.customer?._id || booking.customer;
  if (companyId) io.to(`company:${companyId}`).emit(event, payload);
  if (customerId) io.to(`customer:${customerId}`).emit(event, payload);
  io.to('super-admins').emit('platform:updated', { type: 'booking', ...payload });
}

function broadcastPlatform(type = 'platform') {
  if (io) io.to('super-admins').emit('platform:updated', { type });
}

function broadcastMarketplace(type = 'marketplace', companyId = null) {
  if (!io) return;
  io.to('marketplace').emit('marketplace:updated', { type, companyId: companyId ? String(companyId) : null });
  // Keep every open session of the affected company in sync too (other staff
  // members, and the pending-approval screen waiting for a Super Admin).
  if (companyId) io.to(`company:${companyId}`).emit('workspace:updated', { type, companyId: String(companyId) });
  io.to('super-admins').emit('platform:updated', { type, companyId: companyId ? String(companyId) : null });
}

module.exports = { initSocket, broadcastTracking, broadcastBooking, broadcastPlatform, broadcastMarketplace, broadcastPayment, adminOnlineCount };
