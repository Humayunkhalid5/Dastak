// Smart Dispatch: skills come from the company's own technicians and services.
const test = require('node:test');
const assert = require('node:assert/strict');
const { detectNeeds, matchTechnician } = require('../src/services/skillMatch');
const { scoreTechnician } = require('../src/services/dispatchEngine');
const { pickTechnician } = require('../src/services/autoDispatch');

const techs = [
  { _id: 't1', name: 'Bilal', role: 'Network Engineer', skills: ['Networking', 'Wi-Fi'], status: 'Available', rating: 4.5, experienceYears: 5 },
  { _id: 't2', name: 'Usman', role: 'CCTV Technician', skills: ['Security', 'CCTV', 'Smart door lock'], status: 'Available', rating: 4.9, experienceYears: 9 },
  { _id: 't3', name: 'Ayesha', role: 'IT Field Technician', skills: ['IT support', 'Laptop'], status: 'Available', rating: 4.8, experienceYears: 4 },
];

test('detects the skills a job needs in the company\'s own words', () => {
  const wifi = detectNeeds({ serviceSnapshot: { name: 'Wi-Fi & network setup', category: 'Networking' }, notes: 'Router keeps dropping' }, { technicians: techs });
  assert.deepEqual(wifi.needs.sort(), ['Networking', 'Wi-Fi']);
  const lock = detectNeeds({ serviceSnapshot: { name: 'Home visit' }, notes: 'Fingerprint lock on the main door' }, { technicians: techs });
  assert.ok(lock.needs.includes('Smart door lock') && !lock.needs.includes('Networking'));
  const laptop = detectNeeds({ serviceSnapshot: { name: 'Laptop / PC repair visit', category: 'IT support' }, notes: 'Does not turn on after a power cut, fix it please' }, { technicians: techs });
  assert.ok(laptop.needs.includes('Laptop') && laptop.needs.includes('IT support'));
  assert.ok(!laptop.needs.includes('Networking'));
  const unknown = detectNeeds({ serviceSnapshot: { name: 'Consultation', category: 'General' } }, { technicians: techs });
  assert.equal(unknown.source, 'category');
});

test('the technician with the right skills ranks first, even when others rate higher', () => {
  const booking = { serviceSnapshot: { name: 'Wi-Fi & network setup', category: 'Networking' }, location: 'F-8, Islamabad' };
  const detected = detectNeeds(booking, { technicians: techs });
  const bilal = scoreTechnician(techs[0], booking, 0, { detected });
  const usman = scoreTechnician(techs[1], booking, 0, { detected });
  assert.equal(bilal.fit, 'strong');
  assert.equal(usman.fit, 'none');
  assert.ok(bilal.breakdown.skillMatchScore > usman.breakdown.skillMatchScore + 40);
  assert.match(bilal.explanation, /has the skills this job needs/);
  assert.match(usman.explanation, /does not have the skills/);
  // Experience with this exact service adds to the match.
  assert.ok(matchTechnician(techs[0], detected, { pastJobs: 3 }).score > matchTechnician(techs[0], detected).score || matchTechnician(techs[0], detected).score === 100);
});

test('AI auto-dispatch only picks an available technician whose skills fit', () => {
  const recs = [
    { technicianId: 't2', fit: 'none', activeJobs: 0 },
    { technicianId: 't1', fit: 'strong', activeJobs: 0 },
  ];
  assert.equal(pickTechnician(recs, techs).technicianId, 't1');
  assert.equal(pickTechnician(recs, [{ ...techs[0], status: 'On Job' }, techs[1]]), null, 'busy specialist: nobody is assigned');
  assert.equal(pickTechnician([{ technicianId: 't2', fit: 'none', activeJobs: 0 }], techs), null);
});

// Online / remote jobs need no named technician: when the team is away the AI
// accepts them instead of leaving the customer at "Requested". DB part skips
// when MongoDB is not running.
test('AI auto-dispatch accepts an online job when the team is away and nobody fits', async (t) => {
  const mongoose = require('mongoose');
  try { await mongoose.connect(process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak_test_autoaccept', { serverSelectionTimeoutMS: 1500 }); } catch { t.skip('MongoDB is not running'); return; }
  try {
    await mongoose.connection.dropDatabase();
    const Booking = require('../src/models/Booking');
    const Company = require('../src/models/Company');
    const User = require('../src/models/User');
    const { dispatchOne } = require('../src/services/autoDispatch');
    const owner = await User.create({ name: 'Owner', email: 'o@accept.test', password: 'x'.repeat(20), role: 'company' });
    const company = await Company.create({ owner: owner._id, name: 'Remote Co', slug: 'remote-co', email: 'r@accept.test', city: 'Lahore', approvalStatus: 'approved', fulfillmentOptions: ['remote'], aiSettings: { manualStatus: 'away' } });
    const created = new Date(Date.now() - 30 * 60_000);
    const booking = await Booking.create({ reference: 'DST-TEST-1', location: 'Online', company: company._id, customerName: 'Sara', customerPhone: '03001112223', serviceSnapshot: { name: 'Logo design', price: 1000 }, pricing: { finalTotal: 1000 }, fulfillment: { type: 'remote' }, scheduledAt: new Date(), status: 'Pending', statusHistory: [{ status: 'Pending', at: created, byRole: 'customer' }], createdAt: created });
    const result = await dispatchOne(booking, (await Company.findById(company._id).lean()));
    assert.equal(result, 'accepted');
    const after = await Booking.findById(booking._id).lean();
    assert.equal(after.status, 'Assigned');
    assert.equal(after.aiDispatch.outcome, 'accepted');
    assert.deepEqual(after.statusHistory.map((h) => h.status), ['Pending', 'Assigned']);
    assert.equal(await dispatchOne(after, (await Company.findById(company._id).lean())), 'skipped', 'tried once only');
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
