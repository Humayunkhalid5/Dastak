// Loaded before every test file (see the "test" script). Tests never use the
// real AI keys from server/.env: dotenv does not override variables that are
// already set, so blanking them here keeps every test on the fake provider or
// the local HTTP stand-in, with no free-tier quota spent.
for (const name of ['GROQ_API_KEY', 'GEMINI_API_KEY', 'RESEND_API_KEY', 'WHATSAPP_ACCESS_TOKEN', 'SENTRY_DSN', 'OTEL_EXPORTER_OTLP_ENDPOINT']) process.env[name] = '';
if (process.env.AI_ENABLED === undefined) process.env.AI_ENABLED = 'false';
for (const name of ['PASSWORD_BREACH_CHECK']) process.env[name] = 'off'; // no network calls from tests
