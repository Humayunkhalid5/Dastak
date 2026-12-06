// Tool framework for the customer-facing agent.
//
// A tool is { name, description, input (zod schema), parameters (JSON schema
// sent to the model), enabled(ctx), handler(ctx, input) }. Tools never take a
// companyId or customerId argument: both come from the server-built ctx, so a
// crafted prompt cannot reach another tenant's or customer's data.
const { z } = require('zod');
const catalogue = require('./catalogue');
const bookings = require('./bookings');
const profile = require('./profile');
const handoffTool = require('./handoff');
const knowledge = require('./knowledge');
const draft = require('./bookingDraft');

const ALL_TOOLS = [
  profile.getCompanyProfile,
  profile.getBusinessHours,
  catalogue.searchCatalogue,
  catalogue.checkStock,
  bookings.getMyBookings,
  bookings.getBookingStatus,
  knowledge.searchKnowledge,
  draft.createBookingDraft,
  handoffTool.requestHuman,
];

function toolsFor(ctx) {
  return ALL_TOOLS.filter((tool) => !tool.enabled || tool.enabled(ctx));
}

/** Provider-neutral definitions for llm.generate(). */
function definitions(tools) {
  return tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters }));
}

/** Collect every number in a tool result so prices in the reply can be checked. */
function collectNumbers(value, into) {
  if (value === null || value === undefined) return into;
  if (typeof value === 'number' && Number.isFinite(value)) into.add(value);
  else if (typeof value === 'string') (value.match(/\d[\d,]*(?:\.\d+)?/g) || []).forEach((raw) => into.add(Number(raw.replace(/,/g, ''))));
  else if (Array.isArray(value)) value.forEach((item) => collectNumbers(item, into));
  else if (typeof value === 'object') Object.values(value).forEach((item) => collectNumbers(item, into));
  return into;
}

/** Validate and run one tool call. Returns { ok, result, ms }. Never throws. */
async function runTool(tools, call, ctx) {
  const outcome = await runToolInner(tools, call, ctx);
  // Opt-in trace for debugging model behaviour locally (never on by default: results can hold customer data).
  if (process.env.AI_TRACE_TOOLS === '1') console.log(`[tool] ${call.name} ${JSON.stringify(call.arguments || {})} -> ${JSON.stringify(outcome.result).slice(0, 600)}`);
  return outcome;
}

async function runToolInner(tools, call, ctx) {
  const started = Date.now();
  const tool = tools.find((candidate) => candidate.name === call.name);
  if (!tool) return { ok: false, result: { error: `Unknown tool ${call.name}` }, ms: 0 };
  const parsed = tool.input.safeParse(call.arguments || {});
  if (!parsed.success) return { ok: false, result: { error: `Invalid input: ${parsed.error.issues.map((issue) => issue.message).join('; ')}` }, ms: Date.now() - started };
  try {
    const result = await tool.handler(ctx, parsed.data);
    collectNumbers(result, ctx.groundedNumbers);
    return { ok: true, result, ms: Date.now() - started };
  } catch (error) {
    return { ok: false, result: { error: 'Tool failed; tell the customer you could not check this right now.' }, ms: Date.now() - started, error };
  }
}

const emptyInput = z.object({}).strict().or(z.object({}).passthrough());

module.exports = { ALL_TOOLS, toolsFor, definitions, runTool, collectNumbers, emptyInput };
