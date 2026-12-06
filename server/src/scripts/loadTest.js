// Small load test with no extra dependencies (Phase 5.10).
//
//   npm run load:test                         # 20 users for 20 s against localhost
//   npm run load:test -- --url https://api.example.com --users 50 --seconds 60
//   npm run load:test -- --token <company JWT> --path /api/chats/conversations
//
// Run it against your own server only. For AI chat load, start the server with
// AI_PROVIDER=fake so no free-tier quota is used. Prints throughput, latency
// percentiles and errors per path; exits 1 if p95 or error rate is over budget.
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const base = arg('url', process.env.LOAD_URL || 'http://localhost:5000').replace(/\/$/, '');
const users = Number(arg('users', 20));
const seconds = Number(arg('seconds', 20));
const token = arg('token', process.env.LOAD_TOKEN || '');
const p95Budget = Number(arg('p95', 800));
const errorBudget = Number(arg('errors', 0.01));
const paths = arg('path', '') ? [arg('path')] : ['/api/health', '/api/companies?limit=12', '/api/companies?city=Lahore&limit=12'];

const stats = new Map(paths.map((path) => [path, { latencies: [], errors: 0, statuses: {} }]));

async function worker(deadline, offset) {
  let i = offset;
  while (Date.now() < deadline) {
    const path = paths[i % paths.length];
    i += 1;
    const entry = stats.get(path);
    const started = performance.now();
    try {
      const response = await fetch(`${base}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(10000) });
      await response.arrayBuffer();
      entry.statuses[response.status] = (entry.statuses[response.status] || 0) + 1;
      if (response.status >= 500 || response.status === 429) entry.errors += 1;
    } catch {
      entry.errors += 1;
      entry.statuses.network = (entry.statuses.network || 0) + 1;
    }
    entry.latencies.push(performance.now() - started);
  }
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0);

(async () => {
  console.log(`Load test: ${users} users for ${seconds}s against ${base}`);
  const deadline = Date.now() + seconds * 1000;
  await Promise.all(Array.from({ length: users }, (_, index) => worker(deadline, index)));
  let failed = false;
  let total = 0;
  for (const [path, entry] of stats) {
    const sorted = [...entry.latencies].sort((a, b) => a - b);
    const count = sorted.length;
    total += count;
    const errorRate = count ? entry.errors / count : 1;
    const p95 = pct(sorted, 95);
    const over = p95 > p95Budget || errorRate > errorBudget;
    failed ||= over;
    console.log(`${over ? '✗' : '✓'} ${path}  ${count} req  ${(count / seconds).toFixed(1)} req/s  p50 ${pct(sorted, 50).toFixed(0)} ms  p95 ${p95.toFixed(0)} ms  p99 ${pct(sorted, 99).toFixed(0)} ms  errors ${(errorRate * 100).toFixed(2)}%  ${JSON.stringify(entry.statuses)}`);
  }
  console.log(`Total ${total} requests, ${(total / seconds).toFixed(1)} req/s. Budget: p95 ≤ ${p95Budget} ms, errors ≤ ${errorBudget * 100}%.`);
  console.log('Note: the API rate limit (300/min per IP in production) will show as 429 errors when testing from one machine.');
  process.exit(failed ? 1 : 0);
})();
