// OpenTelemetry tracing (Phase 5.1). Off unless OTEL_EXPORTER_OTLP_ENDPOINT is
// set, so development and tests pay nothing. Free setup: run Jaeger locally
//   docker run -d --name jaeger -p 16686:16686 -p 4318:4318 jaegertracing/jaeger:latest
// then set OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 and open
// http://localhost:16686. One trace shows the HTTP request, Express route,
// MongoDB queries and every model call (GenAI span) of an AI reply.
//
// Must be required before express / mongoose are loaded (top of server.js and
// the worker), so the instrumentations can patch them.
let sdk = null;

function startTracing(serviceName = process.env.OTEL_SERVICE_NAME || 'dastak-api') {
  const endpoint = String(process.env.OTEL_EXPORTER_OTLP_ENDPOINT || '').trim().replace(/\/$/, '');
  if (!endpoint || sdk) return null;
  const { NodeSDK } = require('@opentelemetry/sdk-node');
  const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
  const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');
  const { ExpressInstrumentation } = require('@opentelemetry/instrumentation-express');
  const { MongooseInstrumentation } = require('@opentelemetry/instrumentation-mongoose');
  const { resourceFromAttributes } = require('@opentelemetry/resources');
  const { ATTR_SERVICE_NAME } = require('@opentelemetry/semantic-conventions');

  sdk = new NodeSDK({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: serviceName }),
    traceExporter: new OTLPTraceExporter({ url: `${endpoint}/v1/traces` }),
    instrumentations: [
      // Health checks and socket polling would drown out real traffic.
      new HttpInstrumentation({ ignoreIncomingRequestHook: (req) => /^\/(api\/health|socket\.io)/.test(req.url || '') }),
      new ExpressInstrumentation(),
      // Query shapes only: values (names, phones, messages) never leave the server.
      new MongooseInstrumentation({ suppressInternalInstrumentation: true }),
    ],
  });
  sdk.start();
  const stop = () => sdk?.shutdown().catch(() => {});
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  return sdk;
}

/**
 * Wrap one model call in an OpenTelemetry GenAI span. With tracing off the API
 * is a no-op, so this costs nothing. Prompts and replies are not recorded,
 * only provider, model, token counts and outcome.
 */
async function withGenAiSpan({ provider, model, feature }, run) {
  const { trace, SpanStatusCode, SpanKind } = require('@opentelemetry/api');
  const tracer = trace.getTracer('dastak-ai');
  return tracer.startActiveSpan(`chat ${model || provider}`, { kind: SpanKind.CLIENT, attributes: { 'gen_ai.operation.name': 'chat', 'gen_ai.system': provider, 'gen_ai.request.model': model || '', 'dastak.ai.feature': feature || '' } }, async (span) => {
    try {
      const result = await run();
      span.setAttributes({
        'gen_ai.response.model': result?.model || model || '',
        'gen_ai.usage.input_tokens': result?.usage?.inputTokens || 0,
        'gen_ai.usage.output_tokens': result?.usage?.outputTokens || 0,
        'dastak.ai.rate_limited': Boolean(result?.rateLimited),
      });
      if (result?.finishReason) span.setAttribute('gen_ai.response.finish_reasons', [String(result.finishReason)]);
      return result;
    } catch (error) {
      span.recordException(error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: error.message });
      throw error;
    } finally {
      span.end();
    }
  });
}

module.exports = { startTracing, withGenAiSpan };
