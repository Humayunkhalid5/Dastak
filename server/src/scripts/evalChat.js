#!/usr/bin/env node
// Chat agent evals: npm run eval:chat [-- --live] [-- --case price-en]
//
// Offline (default): the fake provider plays the scripted model answers, so
// the run is free, deterministic and needs no API key. It checks the parts we
// own: tools and their scoping, guardrails, PII masking, hand-offs.
// --live: the configured real model (Groq, Gemini) answers instead and the
// `expect` blocks grade it. Needs AI_ENABLED=true and a key; uses free quota.
//
// Uses a throwaway database (EVAL_MONGODB_URI, default dastak_eval), never the
// app database. Results are written to evals/chat/results/<timestamp>.json.
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const args = process.argv.slice(2);
const live = args.includes('--live');
const only = args.includes('--case') ? args[args.indexOf('--case') + 1] : null;
if (!live) {
  process.env.AI_ENABLED = 'true';
  process.env.AI_PROVIDER = 'fake';
}
process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER || 'hash';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'warn';

const root = path.join(__dirname, '..', '..', 'evals', 'chat');
const { cases } = JSON.parse(fs.readFileSync(path.join(root, 'cases.json'), 'utf8'));
const fixture = JSON.parse(fs.readFileSync(path.join(root, 'fixture.json'), 'utf8'));
const uri = process.env.EVAL_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak_eval';

async function seed() {
  const Company = require('../models/Company');
  const User = require('../models/User');
  const Service = require('../models/Service');
  const Inventory = require('../models/Inventory');
  const Booking = require('../models/Booking');
  const AiKnowledgeItem = require('../models/AiKnowledgeItem');
  const { ingestItem } = require('../ai/rag/indexer');
  await mongoose.connection.dropDatabase();
  const owner = await User.create({ name: 'Eval Owner', email: 'owner@eval.test', password: 'x'.repeat(24), role: 'company' });
  const customer = await User.create({ name: 'Eval Customer', email: 'customer@eval.test', password: 'x'.repeat(24), role: 'customer' });
  const company = await Company.create({ ...fixture.company, owner: owner._id, approvalStatus: 'approved' });
  await Service.create(fixture.services.map((service, index) => ({ ...service, company: company._id, serviceId: `S${index + 1}`, status: 'Active' })));
  await Inventory.create(fixture.inventory.map((item) => ({ ...item, company: company._id })));
  for (const faq of fixture.faqs) {
    const item = await AiKnowledgeItem.create({ ...faq, type: 'faq', company: company._id });
    await ingestItem(item._id);
  }
  const booking = await Booking.create({
    reference: 'DST-EVAL-0001', company: company._id, customer: customer._id, customerName: customer.name,
    serviceSnapshot: { name: 'AC Service', price: 3500 }, scheduledAt: new Date(), location: 'DHA Lahore',
  });
  return { company, customer, booking };
}

function grade(testCase, turn, input, modelInputs) {
  const expect = testCase.expect || {};
  const failures = [];
  const text = turn.text || '';
  const used = (turn.toolCalls || []).map((call) => call.name);
  if (expect.rateLimited !== undefined && Boolean(turn.rateLimited) !== expect.rateLimited) failures.push(`rateLimited should be ${expect.rateLimited}`);
  if (turn.rateLimited) return failures;
  if (expect.tools) {
    if (!expect.tools.length && used.length) failures.push(`expected no tools, used ${used.join(', ')}`);
    expect.tools.filter((name) => !used.includes(name)).forEach((name) => failures.push(`did not call ${name}`));
  }
  (expect.include || []).filter((pattern) => !new RegExp(pattern, 'i').test(text)).forEach((pattern) => failures.push(`reply lacks /${pattern}/`));
  (expect.exclude || []).filter((pattern) => new RegExp(pattern, 'i').test(text)).forEach((pattern) => failures.push(`reply contains /${pattern}/`));
  if (expect.handoff !== undefined && Boolean(turn.handoff) !== expect.handoff) failures.push(`handoff should be ${expect.handoff}`);
  // Reply in the customer's script: English or Roman Urdu questions get no Urdu-script reply, and the reverse.
  if (expect.script === 'latin' && /[؀-ۿ]/.test(text)) failures.push('reply is in Urdu script, customer wrote in Latin letters');
  if (expect.script === 'urdu' && text && !/[؀-ۿ]/.test(text)) failures.push('reply is not in Urdu script');
  if (expect.guardrailPassed !== undefined && turn.guardrail?.passed !== expect.guardrailPassed) failures.push(`guardrail.passed should be ${expect.guardrailPassed}`);
  (expect.inputFlags || []).filter((flag) => !input.flags.includes(flag)).forEach((flag) => failures.push(`input flag ${flag} missing`));
  (expect.modelNeverSaw || []).filter((needle) => modelInputs.includes(needle)).forEach((needle) => failures.push(`model saw "${needle}"`));
  return failures;
}

async function main() {
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 3000 });
  } catch (error) {
    console.error(`MongoDB is not reachable at ${uri}: ${error.message}`);
    process.exit(2);
  }
  const { runAgentTurn, llmUsable } = require('../ai/chatAgent/orchestrator');
  const { resolveAvailability } = require('../ai/chatAgent/availability');
  const { checkInput } = require('../ai/guardrails');
  const llm = require('../ai/llm');
  if (live && !llmUsable()) {
    console.error('--live needs AI_ENABLED=true and a provider key (GROQ_API_KEY) in server/.env.');
    process.exit(2);
  }
  const { company, customer, booking } = await seed();
  const availability = resolveAvailability(company, new Date(), { onlineCount: 0 });
  const results = [];
  for (const testCase of cases.filter((item) => !only || item.id === only)) {
    if (live && testCase.expect?.rateLimited) continue;
    llm.fakeProvider.reset();
    if (!live) llm.fakeProvider.enqueue(...(testCase.script || []));
    const input = checkInput(testCase.message);
    const started = Date.now();
    let turn;
    let attempts = 0;
    for (;;) {
      attempts += 1;
      try {
        turn = await runAgentTurn({ company, booking, customerId: customer._id, history: [{ role: 'user', content: testCase.message }], availability, feature: 'eval' });
      } catch (error) {
        turn = { text: '', error: error.message };
      }
      // A rate-limited live turn has no answer to grade: wait and try again.
      if (!live || !turn.rateLimited || attempts >= 4) break;
      const waitSeconds = Math.min(Math.max(Number(turn.retryAfterSeconds) || 30, 30), 65);
      console.log(`  … ${testCase.id}: rate limited, retrying in ${waitSeconds} s`);
      await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
    }
    const modelInputs = JSON.stringify(llm.fakeProvider.calls.map((call) => call.messages));
    let failures = turn.error ? [`error: ${turn.error}`] : grade(live && testCase.liveExpect ? { ...testCase, expect: testCase.liveExpect } : testCase, turn, input, live ? '' : modelInputs);
    if (live && turn.rateLimited) failures = [`rate limited after ${attempts} attempts, reply not graded`];
    results.push({ id: testCase.id, passed: failures.length === 0, failures, reply: turn.text, tools: (turn.toolCalls || []).map((call) => call.name), handoff: Boolean(turn.handoff), guardrail: turn.guardrail, rateLimited: Boolean(turn.rateLimited), attempts, ms: Date.now() - started });
    console.log(`${failures.length ? '✖' : '✔'} ${testCase.id}${failures.length ? `  ${failures.join('; ')}` : ''}`);
    if (live) await new Promise((resolve) => setTimeout(resolve, 1500)); // stay under free-tier rate limits
  }
  const passed = results.filter((result) => result.passed).length;
  console.log(`\n${passed}/${results.length} passed (${live ? 'live model' : 'offline, scripted model'})`);
  const dir = path.join(root, 'results');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}${live ? '-live' : ''}.json`);
  fs.writeFileSync(file, JSON.stringify({ live, at: new Date(), passed, total: results.length, results }, null, 2));
  console.log(`Results: ${path.relative(process.cwd(), file)}`);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
