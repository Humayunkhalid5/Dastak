// Send Socket.IO events from anywhere: controllers, the in-process job
// runner, or the separate worker process.
//
// In the API process the live Socket.IO server is used directly. In the
// worker (no Socket.IO server) events are published on Redis; every API
// instance relays them to its own local clients (io.local, so a client
// never gets the same event twice).
const { getRedis, createRedisConnection } = require('../config/redis');
const logger = require('../utils/logger');

const CHANNEL = `${process.env.QUEUE_PREFIX || 'dastak'}:emit`;
let io = null;
let subscriber = null;

function setIo(server) {
  io = server;
  const redis = getRedis();
  if (server && redis && !subscriber) {
    subscriber = createRedisConnection({ purpose: 'emit-relay' });
    subscriber.subscribe(CHANNEL).catch((error) => logger.warn({ err: error.message }, 'emit relay subscribe failed'));
    subscriber.on('message', (channel, raw) => {
      if (channel !== CHANNEL) return;
      try {
        const { rooms, event, payload } = JSON.parse(raw);
        rooms.forEach((room) => io.local.to(room).emit(event, payload));
      } catch (error) {
        logger.warn({ err: error.message }, 'bad relayed event');
      }
    });
  }
}

/** Emit `event` with `payload` to each room. Never throws. */
function emitTo(rooms, event, payload) {
  const list = [...new Set((Array.isArray(rooms) ? rooms : [rooms]).filter(Boolean).map(String))];
  if (!list.length) return;
  try {
    if (io) {
      list.forEach((room) => io.to(room).emit(event, payload));
      return;
    }
    const redis = getRedis();
    if (redis) redis.publish(CHANNEL, JSON.stringify({ rooms: list, event, payload })).catch(() => {});
  } catch (error) {
    logger.warn({ err: error.message, event }, 'emit failed');
  }
}

function getIo() {
  return io;
}

module.exports = { setIo, emitTo, getIo };
