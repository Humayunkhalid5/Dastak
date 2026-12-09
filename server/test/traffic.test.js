const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const traffic = require('../src/observability/traffic');

test('system traffic counts API requests per minute, errors and busiest routes', () => {
  const hit = (url, statusCode) => {
    const res = new EventEmitter();
    res.statusCode = statusCode;
    traffic.middleware({ url, originalUrl: url, method: 'GET' }, res, () => {});
    res.emit('finish');
  };
  hit('/api/bookings/6650f0aa11bb22cc33dd44ee/status', 200);
  hit('/api/companies?page=2', 200);
  hit('/api/companies', 500);
  hit('/api/health', 200); // health checks are not traffic
  const snap = traffic.snapshot();
  assert.equal(snap.perMinute.length, 60);
  assert.equal(snap.lastHour.requests, 3);
  assert.equal(snap.lastHour.errors, 1);
  assert.deepEqual(snap.topRoutes[0], { route: 'GET /api/companies', count: 2 });
  assert.ok(snap.topRoutes.some((row) => row.route === 'GET /api/bookings/:id/status'));
});
