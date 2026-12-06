// Structured JSON logs (pino). Every request log line carries `requestId`.
//
// LOG_LEVEL   fatal | error | warn | info | debug | trace | silent (default: info, silent under `node --test`)
// LOG_PRETTY  true to print readable lines locally (needs the pino-pretty dev dependency)
const pino = require('pino');

const underTest = process.argv.includes('--test') || process.env.NODE_TEST_CONTEXT;
const level = process.env.LOG_LEVEL || (underTest ? 'silent' : 'info');

function prettyTransport() {
  if (String(process.env.LOG_PRETTY || '').toLowerCase() !== 'true') return undefined;
  try {
    require.resolve('pino-pretty');
    return { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } };
  } catch {
    return undefined;
  }
}

const logger = pino({
  level,
  base: { service: process.env.SERVICE_NAME || 'dastak-api' },
  redact: {
    paths: ['req.headers.authorization', 'req.headers.cookie', '*.password', '*.token', '*.apiKey'],
    censor: '[redacted]',
  },
  transport: prettyTransport(),
});

module.exports = logger;
