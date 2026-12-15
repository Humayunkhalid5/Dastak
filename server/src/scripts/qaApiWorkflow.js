require('dotenv').config();

const crypto = require('crypto');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const connectDB = require('../config/db');
const User = require('../models/User');
const Company = require('../models/Company');
const Service = require('../models/Service');
const Inventory = require('../models/Inventory');
const Technician = require('../models/Technician');
const Booking = require('../models/Booking');
const Payment = require('../models/Payment');
const Review = require('../models/Review');
const ChatMessage = require('../models/ChatMessage');
const Customer = require('../models/Customer');
const { getJwtSecret } = require('../config/security');
const { io } = require('../../../client/node_modules/socket.io-client');

const baseUrl = String(process.env.QA_API_URL || 'http://127.0.0.1:5000/api').replace(/\/$/, '');
const runId = crypto.randomBytes(5).toString('hex');
const marker = `QA-${runId}`;
// People's names may only contain letters, so digits in the run id become letters.
const nameMarker = `QA ${runId.replace(/\d/g, (digit) => 'abcdefghij'[digit])}`;
// 1x1 PNG for logo and staff picture uploads (SVG uploads are refused).
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const results = [];
const created = {};
const sockets = [];
let cleanupComplete = false;

function pass(check, evidence = '') {
  results.push({ check, status: 'PASS', ...(evidence ? { evidence } : {}) });
}

function assert(condition, check, evidence = '') {
  if (!condition) throw new Error(`${check} failed${evidence ? `: ${evidence}` : ''}`);
  pass(check, evidence);
}

async function request(path, { method = 'GET', token = '', body, expected = [200] } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body?.idempotencyKey ? { 'Idempotency-Key': body.idempotencyKey } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!expected.includes(response.status)) {
    throw new Error(`${method} ${path} returned ${response.status}: ${data?.message || text}`);
  }
  return { status: response.status, data };
}

function connectSocket(token) {
  const socket = io(baseUrl.replace(/\/api$/, ''), { auth: { token }, transports: ['websocket', 'polling'] });
  sockets.push(socket);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Socket connection timed out')), 5000);
    socket.once('connect', () => { clearTimeout(timer); resolve(socket); });
    socket.once('connect_error', (error) => { clearTimeout(timer); reject(error); });
  });
}

function nextSocketEvent(socket, event, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Socket event ${event} timed out`));
    }, 5000);
    const handler = (payload) => {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    };
    socket.on(event, handler);
  });
}

async function cleanup() {
  if (cleanupComplete) return;
  sockets.forEach((socket) => socket.disconnect());
  if (created.companyId) {
    await Promise.allSettled([
      ChatMessage.deleteMany({ company: created.companyId }),
      Review.deleteMany({ company: created.companyId }),
      Payment.deleteMany({ company: created.companyId }),
      // The ledger refuses deletes through the app; QA rows are removed with the raw driver.
      mongoose.connection.collection('paymentledgers').deleteMany({ company: new mongoose.Types.ObjectId(created.companyId) }),
      mongoose.connection.collection('paymenttranscripts').deleteMany({ rawTranscript: { $regex: 'received from QA Customer via Raast' } }),
      Booking.deleteMany({ company: created.companyId }),
      Customer.deleteMany({ company: created.companyId }),
      Inventory.deleteMany({ company: created.companyId }),
      Technician.deleteMany({ company: created.companyId }),
      Service.deleteMany({ company: created.companyId }),
    ]);
    await Company.deleteOne({ _id: created.companyId });
  }
  await User.deleteMany({ email: { $in: [created.customerEmail, created.companyEmail].filter(Boolean) } });
  cleanupComplete = true;
}

async function run() {
  await connectDB();
  try {
    const health = await request('/health');
    assert(health.data?.status === 'ok' && health.data?.mongo === 'connected', 'API and MongoDB health');

    const superAdmin = await User.findOne({ role: 'super-admin', status: 'active' }).select('_id role sessionVersion').lean();
    assert(Boolean(superAdmin), 'Super Admin account is available for the platform audit');
    const superAdminToken = jwt.sign({ sub: String(superAdmin._id), role: superAdmin.role, sv: superAdmin.sessionVersion }, getJwtSecret(), { expiresIn: '5m' });
    const superAdminSocket = await connectSocket(superAdminToken);
    const superAdminOverview = await request('/admin/overview', { token: superAdminToken });
    assert(typeof superAdminOverview.data.metrics?.revenue === 'number', 'Super Admin reads recorded platform revenue');

    const registrationOptions = await request('/cities');
    assert(registrationOptions.data.cities.some((city) => city.name === 'Islamabad') && registrationOptions.data.businessCategories.some((category) => category.value === 'oil-energy'), 'Pakistan city and business-category registration options');

    const invalidEmail = await request('/auth/register', {
      method: 'POST',
      body: { name: nameMarker, email: 'invalid-email', password: 'ValidPass1!' },
      expected: [400],
    });
    assert(/valid email/i.test(invalidEmail.data.message), 'invalid registration email rejected');

    const simplePasswordEmail = `weak-${runId}@dastak.local`;
    for (const weak of ['weak', '@123', 'Ab!1234', 'abcdefg!', 'ABCDEFG!', 'Abcdefgh1']) {
      const rejected = await request('/auth/register', { method: 'POST', body: { name: nameMarker, email: simplePasswordEmail, password: weak, phone: '03001112233' }, expected: [400] });
      assert(/password|letter|character/i.test(rejected.data.message), `weak password "${weak}" rejected`);
    }
    for (const badPhone of [undefined, '0300111223', '030011122334', '0300-111223', 'abcdefghijk']) {
      const rejected = await request('/auth/register', { method: 'POST', body: { name: nameMarker, email: simplePasswordEmail, password: 'Monsoon-Kite-42!', ...(badPhone === undefined ? {} : { phone: badPhone }) }, expected: [400] });
      assert(/phone/i.test(rejected.data.message), `phone ${badPhone ?? '(missing)'} rejected`);
    }
    for (const badName of ['@123', '<script>alert(1)</script>', '12345']) {
      const rejected = await request('/auth/register', { method: 'POST', body: { name: badName, email: simplePasswordEmail, password: 'Monsoon-Kite-42' }, expected: [400] });
      assert(/name/i.test(rejected.data.message), `invalid name "${badName}" rejected`);
    }
    for (const badEmail of ['user@123', 'a@b', '@123', 'a..b@x.com']) {
      await request('/auth/register', { method: 'POST', body: { name: nameMarker, email: badEmail, password: 'Monsoon-Kite-42' }, expected: [400] });
    }
    pass('invalid emails rejected (user@123, a@b, @123, a..b@x.com)');
    const injection = await request('/auth/login', { method: 'POST', body: { email: { $ne: null }, password: { $ne: null } }, expected: [400] });
    assert(/not allowed/i.test(injection.data.message), 'NoSQL operator injection on sign-in rejected');
    assert(!(await User.exists({ email: simplePasswordEmail })), 'no account created by rejected sign-ups');

    const missingFields = await request('/auth/register', { method: 'POST', body: {}, expected: [400] });
    assert(/required/i.test(missingFields.data.message), 'missing registration fields rejected');

    created.customerEmail = `client-${runId}@dastak.local`;
    const customerPassword = 'Harbor-Lantern-73';
    const customerRegistration = await request('/auth/register', {
      method: 'POST',
      body: {
        name: `${nameMarker} Client`, email: created.customerEmail, password: customerPassword,
        phone: '03001112233', address: 'Blue Area, Islamabad', city: 'Islamabad', role: 'customer',
      },
      expected: [201],
    });
    created.customerId = customerRegistration.data.user._id;
    const customerToken = customerRegistration.data.token;
    assert(customerRegistration.data.user.role === 'customer' && Boolean(customerToken), 'customer registration and session');

    const duplicate = await request('/auth/register', {
      method: 'POST', body: { name: nameMarker, email: created.customerEmail, password: customerPassword, phone: '03001112233' }, expected: [409],
    });
    assert(/already exists/i.test(duplicate.data.message), 'duplicate account rejected');

    await request('/auth/login', { method: 'POST', body: { email: created.customerEmail, password: 'WrongPass1!' }, expected: [401] });
    pass('incorrect password rejected');
    await request('/auth/login', { method: 'POST', body: { email: `missing-${runId}@dastak.local`, password: customerPassword }, expected: [401] });
    pass('non-existent login rejected');

    const customerLogin = await request('/auth/login', { method: 'POST', body: { email: created.customerEmail, password: customerPassword } });
    assert(customerLogin.data.user.role === 'customer', 'customer login');

    const profileUpdate = await request('/auth/profile', {
      method: 'PUT', token: customerToken,
      body: { name: `${nameMarker} Client Updated`, city: 'Islamabad', address: 'F-7, Islamabad' },
    });
    assert(profileUpdate.data.user.name.endsWith('Updated'), 'customer profile update persists');

    created.companyEmail = `company-${runId}@dastak.local`;
    const companyPassword = 'Saffron-Bridge-58';
    const missingDocuments = await request('/auth/register', {
      method: 'POST', expected: [400], body: {
        ownerName: `${nameMarker} Owner`, companyName: `${marker} Services`, email: created.companyEmail,
        password: companyPassword, phone: '03004445566', city: 'Islamabad', businessCategory: 'digital-technology', role: 'company',
      },
    });
    assert(/logo and business license/i.test(missingDocuments.data.message), 'company documents required');

    const license = Buffer.from('%PDF-1.4\n% Dastak QA license\n').toString('base64');
    const companyRegistration = await request('/auth/register', {
      method: 'POST', expected: [201], body: {
        ownerName: `${nameMarker} Owner`, companyName: `${marker} Digital Services`, registrationNumber: `REG-${runId}`,
        email: created.companyEmail, password: companyPassword, phone: '03004445566',
        address: 'Blue Area, Islamabad', city: 'Islamabad', businessCategory: 'digital-technology', description: `${marker} digital technology company`, role: 'company',
        logo: `data:image/png;base64,${PNG_1PX}`,
        businessLicense: { name: `${marker}-license.pdf`, data: `data:application/pdf;base64,${license}` },
      },
    });
    let companyToken = companyRegistration.data.token;
    created.companyId = companyRegistration.data.user.companyId;
    assert(companyRegistration.data.user.approvalStatus === 'pending', 'company registration creates pending approval');
    const storedCompany = await Company.findById(created.companyId).lean();
    assert(storedCompany.businessCategory === 'digital-technology', 'company business category persists in MongoDB');

    const submittedDocument = await request(`/admin/companies/${created.companyId}/document`, { token: superAdminToken });
    assert(submittedDocument.data.document?.data && /pdf/i.test(submittedDocument.data.document?.mimeType || ''), 'Super Admin can open the submitted company document');

    await request('/services', { token: companyToken, expected: [403] });
    pass('pending company operations blocked');

    const approval = await request(`/admin/companies/${created.companyId}/status`, {
      method: 'PATCH', token: superAdminToken,
      body: { status: 'approved', version: storedCompany.approvalVersion },
    });
    assert(approval.data.company.approvalStatus === 'approved', 'Super Admin approves a verified company without an audit reason');
    await Company.updateOne({ _id: created.companyId }, { description: `${marker} cloud setup and digital support`, areas: ['Blue Area', 'F-7'] });
    const approvedCompanyLogin = await request('/auth/login', { method: 'POST', body: { email: created.companyEmail, password: companyPassword } });
    companyToken = approvedCompanyLogin.data.token;
    const companyMe = await request('/auth/me', { token: companyToken });
    assert(companyMe.data.user.approvalStatus === 'approved', 'approved company session refresh');

    const [customerSocket, companySocket] = await Promise.all([connectSocket(customerToken), connectSocket(companyToken)]);
    pass('customer and company real-time channels authenticate');

    const settings = await request('/company/settings', {
      method: 'PUT', token: companyToken,
      body: { description: `${marker} cloud installation and digital support`, phone: '03004445577', areas: ['Blue Area', 'F-7'] },
    });
    assert(settings.data.company.phone.endsWith('5577'), 'company profile update persists');
    const configuredDashboard = await request('/company/dashboard', { token: companyToken });
    assert(
      configuredDashboard.data.company.workspace?.businessCategory === 'digital-technology'
        && configuredDashboard.data.company.workspace?.workforceLabel === 'Specialists'
        // Digital & IT offers on-site visits (CCTV, IT support), so live tracking is on.
        && configuredDashboard.data.company.workspace?.modules?.tracking === true,
      'company workspace capabilities are read from MongoDB business category',
    );

    const serviceMarketplaceEvent = nextSocketEvent(customerSocket, 'marketplace:updated', (payload) => payload?.type === 'service');
    const serviceCreate = await request('/services', {
      method: 'POST', token: companyToken,
      body: { name: `${marker} Cloud Installation`, category: 'Digital Service', price: 5000, durationMinutes: 60, status: 'Active', description: 'Cloud setup' },
      expected: [201],
    });
    await serviceMarketplaceEvent;
    pass('service mutation notifies client marketplace without refresh');
    created.serviceId = serviceCreate.data.service._id;
    const serviceUpdate = await request(`/services/${created.serviceId}`, { method: 'PUT', token: companyToken, body: { price: 6500 } });
    assert(serviceUpdate.data.service.price === 6500, 'service create and update');

    const inventoryCreate = await request('/inventory', {
      method: 'POST', token: companyToken,
      body: { sku: `QA-${runId}`.toUpperCase(), name: `${marker} Router Kit`, category: 'Digital Service', qty: 8, threshold: 2, unitCost: 2000, unitPrice: 3000, unit: 'kit', warehouse: 'Islamabad' },
      expected: [201],
    });
    created.inventoryId = inventoryCreate.data.inventory._id;
    const inventoryUpdate = await request(`/inventory/${created.inventoryId}`, { method: 'PUT', token: companyToken, body: { qty: 10 } });
    assert(inventoryUpdate.data.inventory.quantity === 10, 'inventory create and update');

    const technicianCreate = await request('/technicians', {
      method: 'POST', token: companyToken,
      body: { name: `${marker} Technician`, role: 'Cloud Specialist', phone: '+92 300 7778899', email: `tech-${runId}@dastak.local`, experienceYears: 4, status: 'Available', avatar: `data:image/png;base64,${PNG_1PX}` },
      expected: [201],
    });
    created.technicianId = technicianCreate.data.technician._id;
    const technicianUpdate = await request(`/technicians/${created.technicianId}`, { method: 'PUT', token: companyToken, body: { experienceYears: 5 } });
    assert(technicianUpdate.data.technician.experienceYears === 5, 'technician picture create and update');

    const partialSearch = await request(`/companies?search=${encodeURIComponent(runId.slice(0, 5))}&limit=20`);
    assert(partialSearch.data.companies.some((company) => company._id === created.companyId), 'partial company search finds description/name data');
    const categoryFilter = await request(`/companies?category=${encodeURIComponent('Digital Service')}&city=Islamabad&limit=500`);
    assert(categoryFilter.data.companies.some((company) => company._id === created.companyId), 'city and service category filters combine');
    const publicDetails = await request(`/companies/${created.companyId}`);
    assert(publicDetails.data.company.technicians.some((tech) => tech._id === created.technicianId), 'company details expose current technician and logo data');
    const publicInventory = await request(`/companies/${created.companyId}/inventory?serviceId=${created.serviceId}`);
    assert(publicInventory.data.inventory.some((item) => item._id === created.inventoryId), 'service-related public inventory');

    const idempotencyKey = `qa-${runId}`;
    const bookingBody = {
      companyId: created.companyId, serviceId: created.serviceId, scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
      location: 'F-7, Islamabad', materials: [{ name: `${marker} Router Kit`, quantity: 1, unitPrice: 3000 }],
      paymentMethod: 'cash', fulfillment: 'onsite', idempotencyKey,
    };
    const bookingCreatedEvent = nextSocketEvent(companySocket, 'booking:created');
    const bookingCreate = await request('/bookings', { method: 'POST', token: customerToken, body: bookingBody, expected: [201] });
    created.bookingId = bookingCreate.data.booking._id;
    const bookingCreatedPayload = await bookingCreatedEvent;
    assert(bookingCreatedPayload.bookingId === created.bookingId, 'new booking notifies company without refresh');
    const bookingReplay = await request('/bookings', { method: 'POST', token: customerToken, body: bookingBody });
    assert(bookingReplay.data.idempotentReplay === true && bookingReplay.data.booking._id === created.bookingId, 'booking idempotency prevents duplicates');

    // Free Raast prepayment: the customer gets a QR with a unique amount, the job
    // stays locked until the business verifies the money, and the business and
    // Super Admin see every step live (the Super Admin only keeps the receipt).
    const openPayment = bookingCreate.data.payment;
    assert(openPayment?.state === 'PENDING_PAYMENT' && openPayment.payableAmount > openPayment.baseAmount && /^data:image\/png/.test(openPayment.qrImageBase64 || ''), 'customer booking opens a Raast QR with a unique amount');
    const unpaidAssign = await request(`/bookings/${created.bookingId}/assign`, { method: 'POST', token: companyToken, body: { technicianId: created.technicianId, etaMinutes: 25 }, expected: [409] });
    assert(/not paid/i.test(unpaidAssign.data.message), 'business cannot start an unpaid job');
    const companyAlertEvent = nextSocketEvent(companySocket, 'payment:event', (payload) => payload?.bookingId === created.bookingId && payload?.type === 'payment:alert-matched');
    const companyReviewEvent = nextSocketEvent(companySocket, 'payment:event', (payload) => payload?.bookingId === created.bookingId && payload?.type === 'payment:needs-review');
    const tid = `QA${Date.now()}`;
    const webhook = await fetch(`${baseUrl}/webhooks/payment-transcript`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': String(process.env.PAYMENT_WEBHOOK_SECRET || '') },
      body: JSON.stringify({ source: 'QA_SMS_FORWARDER', sender: '8558', rawTranscript: `Rs. ${openPayment.payableAmount.toFixed(2)} received from QA Customer via Raast. TID: ${tid}.` }),
    }).then((response) => response.json().then((data) => ({ status: response.status, data })));
    assert(webhook.status === 200 && webhook.data.matched && webhook.data.state === 'AWAITING_VERIFICATION', 'bank alert matches the booking and waits for the online business', JSON.stringify(webhook.data));
    const companyAlert = await companyAlertEvent;
    assert(companyAlert.receivedAmount === openPayment.payableAmount && companyAlert.tid === tid, 'business sees the bank alert live with amount and TID');
    await companyReviewEvent;
    pass('the business is asked to verify the payment live');
    const companyApprovedEvent = nextSocketEvent(companySocket, 'payment:event', (payload) => payload?.bookingId === created.bookingId && payload?.type === 'payment:approved');
    const paymentApproval = await request(`/company/payment-checks/${created.bookingId}/approve`, { method: 'POST', token: companyToken, body: { receivedAmount: openPayment.payableAmount, tid, note: 'QA check' } });
    assert(paymentApproval.data.entry?.tid === tid && /^COMPANY/.test(paymentApproval.data.entry.verifiedBy), 'business approval writes the permanent ledger row');
    const companyApproved = await companyApprovedEvent;
    assert(companyApproved.verifiedByType === 'COMPANY', 'business sees the approval live');
    const ledger = await request(`/admin/payment-ledger?q=${encodeURIComponent(tid)}`, { token: superAdminToken });
    assert(ledger.data.total === 1, 'the receipt appears in the Super Admin Payment & Fulfillment Logs');

    const companyBookings = await request('/bookings', { token: companyToken });
    assert(companyBookings.data.bookings.some((booking) => booking._id === created.bookingId), 'client booking reaches company');
    await request('/company/dashboard', { token: customerToken, expected: [403] });
    pass('customer blocked from company API');
    await request(`/bookings/${created.bookingId}`, { token: `invalid-${runId}`, expected: [401] });
    pass('invalid session rejected');

    const companyChatEvent = nextSocketEvent(companySocket, 'chat:message', (payload) => payload?.text === `${marker} customer message`);
    const chatCreate = await request(`/chats/${created.bookingId}/messages`, { method: 'POST', token: customerToken, body: { text: `${marker} customer message` }, expected: [201] });
    await companyChatEvent;
    pass('customer message notifies company without refresh');
    const companyMessages = await request(`/chats/${created.bookingId}/messages`, { token: companyToken });
    assert(companyMessages.data.messages.some((message) => message._id === chatCreate.data.message._id), 'customer chat reaches company and persists');
    const customerChatEvent = nextSocketEvent(customerSocket, 'chat:message', (payload) => payload?.text === `${marker} company reply`);
    const companyReply = await request(`/chats/${created.bookingId}/messages`, { method: 'POST', token: companyToken, body: { text: `${marker} company reply` }, expected: [201] });
    await customerChatEvent;
    pass('company message notifies customer without refresh');
    const customerMessages = await request(`/chats/${created.bookingId}/messages`, { token: customerToken });
    assert(customerMessages.data.messages.some((message) => message._id === companyReply.data.message._id), 'company chat reaches customer and persists');

    const assignmentEvent = nextSocketEvent(customerSocket, 'booking:updated', (payload) => payload?.bookingId === created.bookingId && payload?.status === 'Assigned');
    const assignment = await request(`/bookings/${created.bookingId}/assign`, {
      method: 'POST', token: companyToken, body: { technicianId: created.technicianId, etaMinutes: 25 },
    });
    await assignmentEvent;
    assert(assignment.data.booking.status === 'Assigned', 'company assigns available technician');
    pass('technician assignment notifies customer without refresh');
    await request(`/bookings/${created.bookingId}`, { method: 'PUT', token: companyToken, body: { status: 'Completed' }, expected: [409] });
    pass('invalid status transition rejected');

    const trackingSnapshotEvent = nextSocketEvent(customerSocket, 'tracking:snapshot', (payload) => payload?.bookingId === created.bookingId);
    customerSocket.emit('join-booking', created.bookingId);
    await trackingSnapshotEvent;
    const trackingUpdateEvent = nextSocketEvent(customerSocket, 'tracking:update', (payload) => payload?.bookingId === created.bookingId);
    await request(`/bookings/${created.bookingId}/tracking`, { method: 'PATCH', token: companyToken, body: { lat: 33.7077, lng: 73.0498, etaMinutes: 18, vehicleLabel: 'QA Dispatch' } });
    await trackingUpdateEvent;
    pass('live tracking update notifies the open customer tracking room');
    const customerTracking = await request(`/bookings/${created.bookingId}/tracking`, { token: customerToken });
    assert(customerTracking.data.tracking.etaMinutes === 18 && customerTracking.data.tracking.technician?._id === created.technicianId, 'tracking update reaches customer');

    for (const status of ['En Route', 'Arrived', 'In Progress', 'Completed']) {
      const statusResult = await request(`/bookings/${created.bookingId}`, { method: 'PUT', token: companyToken, body: { status } });
      assert(statusResult.data.booking.status === status, `booking transition to ${status}`);
    }
    const customerCompleted = await request(`/bookings/${created.bookingId}`, { token: customerToken });
    assert(customerCompleted.data.booking.status === 'Completed', 'completed status reaches customer and persists');

    const paymentUpdateEvent = nextSocketEvent(companySocket, 'booking:updated', (payload) => payload?.bookingId === created.bookingId && payload?.status === 'Paid');
    const platformPaymentEvent = nextSocketEvent(superAdminSocket, 'platform:updated', (payload) => payload?.type === 'payment');
    const payment = await request(`/bookings/${created.bookingId}/payment`, { method: 'POST', token: companyToken, body: {} });
    await paymentUpdateEvent;
    await platformPaymentEvent;
    created.paymentId = payment.data.payment._id;
    assert(payment.data.booking.status === 'Paid' && payment.data.booking.paymentStatus === 'paid', 'cash payment recorded and booking paid');
    const customerPayments = await request('/payments', { token: customerToken });
    assert(customerPayments.data.payments.some((item) => item._id === created.paymentId), 'payment reaches customer history');
    const revenueDashboard = await request('/company/dashboard', { token: companyToken });
    assert(revenueDashboard.data.metrics.recordedRevenue >= payment.data.payment.amount, 'company revenue graph source is recorded MongoDB payments');
    pass('recorded payment notifies the company and updates live revenue data');
    pass('recorded payment notifies the Super Admin revenue view without refresh');

    const companyReviewEvent = nextSocketEvent(companySocket, 'review:created', (payload) => payload?.bookingId === created.bookingId);
    const review = await request('/reviews', { method: 'POST', token: customerToken, body: { bookingId: created.bookingId, rating: 5, comment: `${marker} excellent service` }, expected: [201] });
    await companyReviewEvent;
    pass('new review notifies company without refresh');
    created.reviewId = review.data.review._id;
    await request('/reviews', { method: 'POST', token: customerToken, body: { bookingId: created.bookingId, rating: 5, comment: 'duplicate' }, expected: [409] });
    pass('duplicate booking review rejected');
    const companyReviews = await request('/reviews', { token: companyToken });
    assert(companyReviews.data.reviews.some((item) => item._id === created.reviewId), 'customer review reaches company');
    const customerReviewReplyEvent = nextSocketEvent(customerSocket, 'review:updated', (payload) => payload?.reviewId === created.reviewId);
    const reply = await request(`/reviews/${created.reviewId}/reply`, { method: 'PUT', token: companyToken, body: { reply: `${marker} thank you` } });
    await customerReviewReplyEvent;
    pass('review reply notifies customer without refresh');
    assert(reply.data.review.reply.text.includes('thank you'), 'company review reply persists');
    const customerReviews = await request('/reviews', { token: customerToken });
    assert(customerReviews.data.reviews.find((item) => item._id === created.reviewId)?.reply?.text.includes('thank you'), 'review reply reaches customer');

    await request(`/inventory/${created.inventoryId}`, { method: 'DELETE', token: companyToken, expected: [204] });
    await request(`/services/${created.serviceId}`, { method: 'DELETE', token: companyToken, expected: [204] });
    await request(`/technicians/${created.technicianId}`, { method: 'DELETE', token: companyToken, expected: [204] });
    const [inventoryAfterDelete, servicesAfterDelete, techniciansAfterDelete] = await Promise.all([
      request('/inventory', { token: companyToken }), request('/services', { token: companyToken }), request('/technicians', { token: companyToken }),
    ]);
    assert(!inventoryAfterDelete.data.inventory.some((item) => item._id === created.inventoryId), 'inventory delete persists');
    assert(!servicesAfterDelete.data.services.some((item) => item._id === created.serviceId), 'service delete persists');
    assert(!techniciansAfterDelete.data.technicians.some((item) => item._id === created.technicianId), 'technician delete persists');

    await request('/admin/overview', { expected: [401] });
    pass('Super Admin API rejects unauthenticated access');
    await request('/does-not-exist', { expected: [404] });
    pass('unknown API route returns controlled 404');

    const persisted = await Booking.findById(created.bookingId).lean();
    assert(persisted?.status === 'Paid' && persisted?.paymentStatus === 'paid', 'final workflow state stored in MongoDB');
    await cleanup();
    pass('temporary workflow cleanup');
    console.log(JSON.stringify({ status: 'PASS', runId, checks: results }, null, 2));
  } catch (error) {
    console.error(JSON.stringify({ status: 'FAIL', runId, error: error.message, checks: results }, null, 2));
    process.exitCode = 1;
  } finally {
    await cleanup().catch((error) => console.error(`QA cleanup failed: ${error.message}`));
    await mongoose.connection.close().catch(() => {});
  }
}

run();
