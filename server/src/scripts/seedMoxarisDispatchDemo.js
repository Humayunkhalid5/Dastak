// Adds Smart Dispatch demo data to the "Moxaris" company only: on-site services,
// technicians with different skills / locations / ratings / workload, and open
// customer bookings, so the Dispatch page ranks technicians differently.
//
//   npm run seed:moxaris-dispatch             add or refresh the demo rows (safe to re-run)
//   npm run seed:moxaris-dispatch -- --remove delete only the rows this script added
//
// Every row it writes is tagged with "DEMO-SD" (serviceId, techId, booking reference),
// so nothing else in the database is touched. Customers on demo bookings are named "(Demo)".
require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const Company = require('../models/Company');
const Service = require('../models/Service');
const Technician = require('../models/Technician');
const Booking = require('../models/Booking');

const TAG = 'DEMO-SD';

const SERVICES = [
  { key: 'wifi', serviceId: `${TAG}-SVC-01`, name: 'Wi-Fi & network setup', category: 'Networking', price: 5000, durationMinutes: 90, description: 'Router, Wi-Fi extender and office LAN setup at your place.' },
  { key: 'laptop', serviceId: `${TAG}-SVC-02`, name: 'Laptop / PC repair visit', category: 'IT support', price: 3000, durationMinutes: 60, description: 'On-site laptop and desktop diagnosis and repair.' },
  { key: 'lock', serviceId: `${TAG}-SVC-03`, name: 'Smart door lock installation', category: 'Security', price: 12000, durationMinutes: 120, description: 'Install and configure a fingerprint / app smart lock.' },
];

// Locations are real Islamabad / Rawalpindi areas, so distances differ per booking city.
const TECHNICIANS = [
  { techId: `${TAG}-T01`, name: 'Bilal Ahmed', role: 'Network Engineer', skills: ['Networking', 'Wi-Fi', 'IT support'], rating: 4.8, experienceYears: 7, status: 'Available', completedJobsCount: 142, onTimeRate: 96, loc: [33.6938, 73.0302, 'G-9 Markaz, Islamabad'] },
  { techId: `${TAG}-T02`, name: 'Usman Tariq', role: 'CCTV Technician', skills: ['Security', 'CCTV', 'Smart door lock'], rating: 4.6, experienceYears: 5, status: 'Available', completedJobsCount: 98, onTimeRate: 93, loc: [33.5973, 73.0479, 'Saddar, Rawalpindi'] },
  { techId: `${TAG}-T03`, name: 'Ayesha Noor', role: 'IT Field Technician', skills: ['IT support', 'Laptop', 'PC repair'], rating: 4.9, experienceYears: 4, status: 'On Job', completedJobsCount: 120, onTimeRate: 98, loc: [33.7206, 73.0556, 'F-7 Markaz, Islamabad'] },
  { techId: `${TAG}-T04`, name: 'Zain Abbasi', role: 'Senior Lead Technician', skills: ['Networking', 'Security', 'IT support'], rating: 4.3, experienceYears: 9, status: 'En Route', completedJobsCount: 260, onTimeRate: 88, loc: [33.5260, 73.1100, 'Bahria Town Phase 7, Rawalpindi'] },
  { techId: `${TAG}-T05`, name: 'Sana Malik', role: 'Junior Technician', skills: ['Wi-Fi', 'Laptop'], rating: 3.9, experienceYears: 1, status: 'Available', completedJobsCount: 18, onTimeRate: 90, loc: [33.6681, 73.0750, 'I-8 Markaz, Islamabad'] },
  { techId: `${TAG}-T06`, name: 'Faisal Raza', role: 'Field Technician', skills: ['CCTV', 'Security'], rating: 4.1, experienceYears: 3, status: 'On Job', completedJobsCount: 64, onTimeRate: 85, loc: [33.5330, 73.1550, 'DHA Phase 2, Islamabad Expressway'] },
  { techId: `${TAG}-T07`, name: 'Kamran Shah', role: 'Network Engineer', skills: ['Networking', 'Wi-Fi'], rating: 4.7, experienceYears: 6, status: 'Off Duty', completedJobsCount: 110, onTimeRate: 94, loc: [33.6425, 72.9930, 'H-13, Islamabad'] },
];

const day = (n, hour) => { const d = new Date(); d.setDate(d.getDate() + n); d.setHours(hour, 0, 0, 0); return d; };

// Open jobs that Smart Dispatch should rank.
const OPEN_BOOKINGS = [
  { ref: '01', service: 'wifi', customerName: 'Ayesha Khan (Demo)', phone: '03001234501', location: 'House 12, Street 4, F-8/3, Islamabad', when: day(1, 10), urgent: true, notes: 'Office Wi-Fi keeps dropping, need a new router setup.' },
  { ref: '02', service: 'CCTV installation (4 cameras)', customerName: 'Ali Raza (Demo)', phone: '03001234502', location: 'Shop 7, Commercial Market, Satellite Town, Rawalpindi', when: day(1, 12), notes: 'Four cameras for a shop, DVR included.' },
  { ref: '03', service: 'laptop', customerName: 'Fatima Sheikh (Demo)', phone: '03001234503', location: 'Flat 3B, Jinnah Avenue, Blue Area, Islamabad', when: day(1, 15), notes: 'Laptop does not turn on after a power cut.' },
  { ref: '04', service: 'lock', customerName: 'Hassan Qureshi (Demo)', phone: '03001234504', location: 'House 45, Street 9, Chaklala Scheme III, Rawalpindi', when: day(2, 11), notes: 'Fingerprint lock on the main door.' },
  { ref: '05', service: 'IT support visit', customerName: 'Nadia Iqbal (Demo)', phone: '03001234505', location: 'Office 210, I-9 Industrial Area, Islamabad', when: day(2, 14), urgent: true, notes: 'Five office PCs cannot reach the printer.' },
  { ref: '06', service: 'wifi', customerName: 'Omar Farooq (Demo)', phone: '03001234506', location: 'House 88, Gulraiz Housing, Rawalpindi', when: day(3, 16), notes: 'Need Wi-Fi coverage on all three floors.' },
];

// Jobs already given to technicians, so their workload differs.
const BUSY_BOOKINGS = [
  { ref: '11', tech: `${TAG}-T03`, status: 'In Progress', service: 'laptop', customerName: 'Imran Butt (Demo)', phone: '03001234511', location: 'House 5, F-7/2, Islamabad', when: day(0, 9) },
  { ref: '12', tech: `${TAG}-T03`, status: 'Assigned', service: 'IT support visit', customerName: 'Rabia Anwar (Demo)', phone: '03001234512', location: 'Office 14, F-6 Markaz, Islamabad', when: day(0, 15) },
  { ref: '13', tech: `${TAG}-T04`, status: 'En Route', service: 'wifi', customerName: 'Tariq Mehmood (Demo)', phone: '03001234513', location: 'House 31, Bahria Town Phase 8, Rawalpindi', when: day(0, 11) },
  { ref: '14', tech: `${TAG}-T06`, status: 'In Progress', service: 'CCTV installation (4 cameras)', customerName: 'Saad Hussain (Demo)', phone: '03001234514', location: 'Plot 9, DHA Phase 2, Islamabad', when: day(0, 10) },
  { ref: '15', tech: `${TAG}-T06`, status: 'Assigned', service: 'lock', customerName: 'Mehwish Ali (Demo)', phone: '03001234515', location: 'House 70, DHA Phase 1, Islamabad', when: day(0, 14) },
  { ref: '16', tech: `${TAG}-T06`, status: 'Assigned', service: 'CCTV installation (4 cameras)', customerName: 'Junaid Akhtar (Demo)', phone: '03001234516', location: 'House 3, Sector B, DHA Phase 2, Islamabad', when: day(0, 17) },
];

async function main() {
  await connectDB();
  const company = await Company.findOne({ name: /^moxaris$/i });
  if (!company) throw new Error('Company "Moxaris" not found in this database.');
  const companyId = company._id;

  if (process.argv.includes('--remove')) {
    const tagged = new RegExp(`^${TAG}-`);
    const b = await Booking.deleteMany({ company: companyId, reference: new RegExp(`^DST-${TAG}-`) });
    const t = await Technician.deleteMany({ company: companyId, techId: tagged });
    const s = await Service.deleteMany({ company: companyId, serviceId: tagged });
    console.log(`Removed from Moxaris: ${b.deletedCount} bookings, ${t.deletedCount} technicians, ${s.deletedCount} services.`);
    return;
  }

  // Services: add the demo ones; reuse Moxaris's own services where the name matches.
  const serviceByKey = {};
  for (const svc of SERVICES) {
    const { key, ...fields } = svc;
    // eslint-disable-next-line no-await-in-loop
    serviceByKey[key] = await Service.findOneAndUpdate(
      { company: companyId, serviceId: svc.serviceId },
      { $set: { ...fields, company: companyId, status: 'Active', kind: 'service' } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
  }
  const existingServices = await Service.find({ company: companyId }).lean();
  const findService = (key) => serviceByKey[key] || existingServices.find((s) => s.name === key);

  const techByTechId = {};
  for (const tech of TECHNICIANS) {
    const { loc: [lat, lng, label], ...fields } = tech;
    // eslint-disable-next-line no-await-in-loop
    techByTechId[tech.techId] = await Technician.findOneAndUpdate(
      { company: companyId, techId: tech.techId },
      { $set: {
        ...fields,
        company: companyId,
        phone: `0312${tech.techId.slice(-2)}45678`,
        email: `${tech.name.toLowerCase().replace(/[^a-z]+/g, '.')}@moxaris.demo`,
        currentLocation: { lat, lng, label },
        locationCoordinates: { type: 'Point', coordinates: [lng, lat] },
      } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
  }

  const writeBooking = async (row, extra) => {
    const svc = findService(row.service);
    if (!svc) throw new Error(`Service "${row.service}" not found for Moxaris.`);
    const price = svc.price;
    const reference = `DST-${TAG}-${row.ref}`;
    return Booking.findOneAndUpdate(
      { reference },
      { $set: {
        reference,
        company: companyId,
        customer: null,
        service: svc._id,
        serviceSnapshot: { name: svc.name, category: svc.category, price, kind: 'service', unit: '' },
        items: [{ service: svc._id, name: svc.name, category: svc.category, kind: 'service', price, quantity: 1, total: price }],
        customerName: row.customerName,
        customerPhone: row.phone,
        location: row.location,
        scheduledAt: row.when,
        urgent: Boolean(row.urgent),
        notes: row.notes || '',
        fulfillment: { type: 'onsite', fee: 0 },
        pricing: { serviceTotal: price, materialsTotal: 0, fee: 0, tax: 0, finalTotal: price },
        paymentMethod: 'cash',
        paymentStatus: 'unpaid',
        channel: 'web',
        ...extra,
      } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
  };

  for (const row of OPEN_BOOKINGS) {
    // Re-running resets these to open, so the demo always has jobs to dispatch.
    // eslint-disable-next-line no-await-in-loop
    await writeBooking(row, { status: 'Pending', technician: null, statusHistory: [{ status: 'Pending', at: new Date(), byRole: 'customer', note: 'Demo booking' }] });
  }
  for (const row of BUSY_BOOKINGS) {
    const tech = techByTechId[row.tech];
    // eslint-disable-next-line no-await-in-loop
    await writeBooking(row, { status: row.status, technician: tech._id, statusHistory: [{ status: 'Pending', at: new Date(), byRole: 'customer', note: 'Demo booking' }, { status: row.status, at: new Date(), byRole: 'company', note: 'Demo workload' }] });
  }

  console.log(`Moxaris (${companyId}) demo data ready:`);
  console.log(`  ${SERVICES.length} on-site services, ${TECHNICIANS.length} technicians, ${OPEN_BOOKINGS.length} open bookings, ${BUSY_BOOKINGS.length} busy bookings.`);
}

main()
  .catch((error) => { console.error(error.message); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());
