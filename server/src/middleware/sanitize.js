// Request hardening applied to every API call, before any route runs.
//
// 1. NoSQL operator injection: a body like {"email": {"$ne": null}} or a
//    query string like ?status[$ne]=x would turn a lookup into "match
//    anything". Keys starting with "$" are never legitimate input here, so the
//    request is rejected.
// 2. Prototype pollution: "__proto__", "constructor" and "prototype" keys are
//    rejected so merged objects cannot gain inherited properties.
// 3. Absurdly deep payloads are rejected (they only exist to exhaust the parser).
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 12;

function findProblem(value, depth = 0, path = '') {
  if (depth > MAX_DEPTH) return `${path || 'body'} is nested too deeply`;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const problem = findProblem(value[index], depth + 1, `${path}[${index}]`);
      if (problem) return problem;
    }
    return null;
  }
  if (value && typeof value === 'object' && !Buffer.isBuffer(value)) {
    for (const key of Object.keys(value)) {
      if (key.startsWith('$')) return `"${key}" is not allowed in ${path || 'the request'}`;
      if (FORBIDDEN_KEYS.has(key)) return `"${key}" is not allowed`;
      const problem = findProblem(value[key], depth + 1, path ? `${path}.${key}` : key);
      if (problem) return problem;
    }
  }
  return null;
}

function rejectInjection(req, res, next) {
  // JSON.parse creates "__proto__" as an own key, so Object.keys sees it.
  const problem = findProblem(req.body, 0, 'body') || findProblem(req.query, 0, 'query') || findProblem(req.params, 0, 'params');
  if (problem) return res.status(400).json({ message: `Invalid request: ${problem}`, requestId: req.requestId });
  return next();
}

module.exports = { rejectInjection, findProblem };
