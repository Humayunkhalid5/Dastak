// System traffic for the Super Admin console: API requests per minute for the
// last hour, errors, response times, the busiest routes and live connections.
// Kept in memory on this server (free, no extra service); it starts again
// from zero when the API restarts. With several API servers each shows its own.
const MINUTES = 60;
const buckets = new Map(); // minute (epoch / 60000) -> { requests, errors, clientErrors, totalMs, routes: Map }
const startedAt = Date.now();

const minuteOf = (time) => Math.floor(time / 60000);

// /api/bookings/6650f0.../status -> /api/bookings/:id/status (ids and numbers collapsed).
function routeKey(method, url) {
  const path = String(url || '').split('?')[0]
    .replace(/\/[0-9a-f]{24}(?=\/|$)/gi, '/:id')
    .replace(/\/[A-Z]{2,5}-[A-Z0-9-]+(?=\/|$)/g, '/:ref')
    .replace(/\/\d+(?=\/|$)/g, '/:n');
  return `${method} ${path}`.slice(0, 120);
}

function prune(now) {
  const oldest = minuteOf(now) - MINUTES;
  for (const key of buckets.keys()) if (key <= oldest) buckets.delete(key);
}

/** Express middleware: counts every API request when its response finishes. */
function middleware(req, res, next) {
  if (!req.url.startsWith('/api/') || req.url.startsWith('/api/health')) return next();
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const now = Date.now();
    const key = minuteOf(now);
    let bucket = buckets.get(key);
    if (!bucket) { bucket = { requests: 0, errors: 0, clientErrors: 0, totalMs: 0, routes: new Map() }; buckets.set(key, bucket); prune(now); }
    bucket.requests += 1;
    if (res.statusCode >= 500) bucket.errors += 1;
    else if (res.statusCode >= 400) bucket.clientErrors += 1;
    bucket.totalMs += Number(process.hrtime.bigint() - started) / 1e6;
    const route = routeKey(req.method, req.originalUrl || req.url);
    bucket.routes.set(route, (bucket.routes.get(route) || 0) + 1);
  });
  return next();
}

function snapshot({ io } = {}) {
  const now = Date.now();
  prune(now);
  const current = minuteOf(now);
  const perMinute = [];
  const routes = new Map();
  let requests = 0; let errors = 0; let clientErrors = 0; let totalMs = 0;
  for (let minute = current - MINUTES + 1; minute <= current; minute += 1) {
    const bucket = buckets.get(minute);
    perMinute.push({ at: new Date(minute * 60000).toISOString(), requests: bucket?.requests || 0, errors: bucket?.errors || 0 });
    if (!bucket) continue;
    requests += bucket.requests; errors += bucket.errors; clientErrors += bucket.clientErrors; totalMs += bucket.totalMs;
    for (const [route, count] of bucket.routes) routes.set(route, (routes.get(route) || 0) + count);
  }
  const lastMinute = buckets.get(current - 1)?.requests || 0;
  let sockets = 0;
  try { sockets = io?.engine?.clientsCount || 0; } catch { sockets = 0; }
  return {
    since: new Date(Math.max(startedAt, (current - MINUTES + 1) * 60000)).toISOString(),
    lastHour: { requests, errors, clientErrors, averageMs: requests ? Math.round(totalMs / requests) : 0 },
    lastMinute,
    liveConnections: sockets,
    perMinute,
    topRoutes: [...routes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([route, count]) => ({ route, count })),
  };
}

module.exports = { middleware, snapshot, routeKey };
