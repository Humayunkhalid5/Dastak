const mongoose = require('mongoose');
const { hashPassword, verifyPassword } = require('../utils/passwords');
const User = require('../models/User');
const Company = require('../models/Company');
const Booking = require('../models/Booking');
const Payment = require('../models/Payment');
const Review = require('../models/Review');
const Technician = require('../models/Technician');
const SupportRequest = require('../models/SupportRequest');
const { authenticateCredentials, issueSession, clearSession, publicUser } = require('./authController');
const { sendCompanyDecisionEmail } = require('../utils/mailer');
const { broadcastPlatform, broadcastMarketplace } = require('../socket');
const { recentMonths } = require('../utils/months');
const { normalizeEmail } = require('../utils/credentials');
const { newPasswordProblem } = require('../utils/breachedPassword');

function companyClientVisible(company) {
  return company?.approvalStatus === 'approved'
    && company?.clientListed !== false
    && (company.owner?.status || 'active') !== 'suspended';
}

function annotateCompany(company) {
  return { ...company, clientVisible: companyClientVisible(company), ownerStatus: company.owner?.status || 'unknown' };
}

exports.adminLogin = async (req, res) => {
  const user = await authenticateCredentials(req.body.email, req.body.password);
  if (!user) return res.status(401).json({ message: 'Invalid email or password' });
  if (user.role !== 'super-admin') return res.status(403).json({ message: 'Super Admin access required' });
  user.lastLoginAt = new Date();
  await user.save();
  const token = issueSession(res, user, 'dastak_admin_session');
  return res.json({ token, user: publicUser(user) });
};

// Change the Admin password from the sign-in screen. The current password is
// the proof of identity; the new bcrypt hash is written to MongoDB and every
// existing Admin session is invalidated.
exports.adminChangePassword = async (req, res) => {
  const { email, currentPassword, newPassword } = req.body || {};
  if (!email || !currentPassword || !newPassword) return res.status(400).json({ message: 'Email, current password and new password are required' });
  const weak = await newPasswordProblem(String(newPassword), { email });
  if (weak) return res.status(400).json({ message: weak });
  if (String(newPassword) === String(currentPassword)) return res.status(400).json({ message: 'Choose a password different from the current one' });
  const user = await authenticateCredentials(email, currentPassword);
  if (!user || user.role !== 'super-admin') return res.status(401).json({ message: 'Email or current password is incorrect' });
  const admin = await User.findById(user._id).select('+password');
  admin.password = await hashPassword(String(newPassword));
  admin.sessionVersion += 1;
  admin.lastLoginAt = new Date();
  await admin.save();
  const token = issueSession(res, admin, 'dastak_admin_session');
  return res.json({ token, user: publicUser(admin) });
};

exports.adminLogout = async (req, res) => {
  clearSession(res, 'dastak_admin_session');
  return res.status(204).end();
};

exports.adminMe = async (req, res) => res.json({ user: publicUser(req.user) });

exports.overview = async (req, res) => {
  // Twelve months: the last six are shown, the six before are the "previous period".
  const yearMonths = recentMonths(12);
  const trendMonths = yearMonths.slice(6);
  const [trendStart] = yearMonths;
  const since = new Date(trendStart.year, trendStart.month - 1, 1);
  const perMonth = (Model, match = {}) => Model.aggregate([
    { $match: { ...match, createdAt: { $gte: since } } },
    { $group: { _id: { year: { $year: '$createdAt' }, month: { $month: '$createdAt' } }, count: { $sum: 1 } } },
  ]);
  const [companyCounts, userCounts, bookingCounts, finance, review, activeTechnicians, pendingCompanies, openSupport, recentBookings, revenueTrend, jobsByMonth, customersByMonth, companiesByMonth] = await Promise.all([
    Company.aggregate([{ $group: { _id: '$approvalStatus', count: { $sum: 1 } } }]),
    User.aggregate([{ $match: { role: { $ne: 'super-admin' } } }, { $group: { _id: '$role', count: { $sum: 1 } } }]),
    Booking.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Payment.aggregate([{ $match: { status: 'recorded' } }, { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } }]),
    Review.aggregate([{ $match: { published: true } }, { $group: { _id: null, average: { $avg: '$rating' }, count: { $sum: 1 } } }]),
    Technician.countDocuments({ status: { $in: ['Available', 'On Job', 'En Route'] } }),
    Company.find({ approvalStatus: 'pending' }).sort({ createdAt: 1 }).limit(6).lean(),
    SupportRequest.countDocuments({ status: 'open' }),
    Booking.find().populate('company', 'name').sort({ createdAt: -1 }).limit(8).lean(),
    Payment.aggregate([
      { $match: { status: 'recorded', recordedAt: { $gte: since } } },
      { $group: { _id: { year: { $year: '$recordedAt' }, month: { $month: '$recordedAt' } }, amount: { $sum: '$amount' } } },
    ]),
    perMonth(Booking),
    perMonth(User, { role: 'customer' }),
    perMonth(Company),
  ]);
  const pick = (rows, { year, month }, field = 'count') => rows.find((row) => row._id.year === year && row._id.month === month)?.[field] || 0;
  const sumCounts = (rows) => rows.reduce((sum, row) => sum + row.count, 0);
  return res.json({
    metrics: {
      companies: sumCounts(companyCounts),
      customers: userCounts.find((row) => row._id === 'customer')?.count || 0,
      jobs: sumCounts(bookingCounts),
      revenue: finance[0]?.total || 0,
      payments: finance[0]?.count || 0,
      averageRating: review[0]?.average || 0,
      reviews: review[0]?.count || 0,
      activeTechnicians,
      openSupport,
    },
    companyCounts,
    bookingCounts,
    pendingCompanies,
    recentBookings,
    // Last six calendar months, oldest first, with empty months as 0.
    revenueTrend: trendMonths.map(({ year, month }) => ({
      _id: { year, month },
      amount: pick(revenueTrend, { year, month }, 'amount'),
    })),
    // The six months before those, same order, for the dashed "previous period" line.
    previousRevenueTrend: yearMonths.slice(0, 6).map(({ year, month }) => ({ _id: { year, month }, amount: pick(revenueTrend, { year, month }, 'amount') })),
    // New jobs, customers and companies per month (last six months), for sparklines and "vs last month".
    monthly: trendMonths.map((key) => ({ _id: key, jobs: pick(jobsByMonth, key), customers: pick(customersByMonth, key), companies: pick(companiesByMonth, key) })),
    mongo: { state: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected', database: mongoose.connection.name },
    system: {
      uptimeSeconds: Math.round(process.uptime()),
      memoryMb: Math.round(process.memoryUsage().rss / 1048576),
      node: process.version,
      environment: process.env.NODE_ENV || 'development',
    },
  });
};

exports.listCompanies = async (req, res) => {
  const companies = await Company.find().populate('owner', 'name email status').sort({ createdAt: -1 }).lean();
  return res.json({ companies: companies.map(annotateCompany) });
};

exports.listRequests = async (req, res) => res.json({
  companies: (await Company.find({ approvalStatus: { $in: ['pending', 'rejected'] } })
    .populate('owner', 'name email status')
    .sort({ createdAt: 1 })
    .lean()).map(annotateCompany),
});

exports.listReviews = async (req, res) => res.json({
  reviews: await Review.find()
    .populate('customer', 'name email')
    .populate('company', 'name city')
    .populate('booking', 'reference serviceSnapshot')
    .sort({ createdAt: -1 })
    .limit(500)
    .lean(),
});

exports.getCompanyDocument = async (req, res) => {
  const company = await Company.findById(req.params.id).select('+businessLicense.data').lean();
  if (!company?.businessLicense?.data) return res.status(404).json({ message: 'Business license is not available' });
  return res.json({ document: company.businessLicense });
};

exports.setCompanyStatus = async (req, res) => {
  const status = req.body.status;
  if (!['approved', 'rejected', 'suspended'].includes(status)) return res.status(400).json({ message: 'Status must be approved, rejected or suspended' });
  const company = await Company.findOneAndUpdate(
    { _id: req.params.id, approvalVersion: Number(req.body.version) },
    { approvalStatus: status, approvedAt: status === 'approved' ? new Date() : null, $inc: { approvalVersion: 1 } },
    { new: true }
  );
  if (!company) return res.status(409).json({ message: 'Company was updated elsewhere; refresh and try again' });
  // Approval re-activates the owner and keeps their current session so their
  // waiting screen opens the workspace immediately (team members the owner
  // deactivated stay deactivated); rejection/suspension locks out the whole team.
  if (status === 'approved') {
    await User.updateOne(company.owner ? { _id: company.owner } : { company: company._id, role: 'company' }, { status: 'active' });
  } else {
    await User.updateMany({ company: company._id, role: 'company' }, { status: 'suspended', $inc: { sessionVersion: 1 } });
  }
  const email = await sendCompanyDecisionEmail(company, status).catch((error) => ({ delivered: false, reason: error.message }));
  broadcastMarketplace('company-status', company._id);
  return res.json({ company, email });
};

exports.listUsers = async (req, res) => res.json({ users: await User.find({ role: { $ne: 'super-admin' } }).populate('company', 'name').sort({ createdAt: -1 }).lean() });

exports.setUserStatus = async (req, res) => {
  const status = req.body.status;
  if (!['active', 'suspended'].includes(status)) return res.status(400).json({ message: 'Invalid user status' });
  const user = await User.findOneAndUpdate({ _id: req.params.id, role: { $ne: 'super-admin' } }, { status, $inc: { sessionVersion: 1 } }, { new: true });
  if (!user) return res.status(404).json({ message: 'User not found' });
  broadcastPlatform('user');
  return res.json({ user });
};

// Recovery for customers and companies who forgot their password: the admin
// sets a new one, its bcrypt hash replaces the old one in MongoDB, and every
// existing session for that account is signed out.
exports.setUserPassword = async (req, res) => {
  const password = String(req.body.password || '');
  const user = await User.findOne({ _id: req.params.id, role: { $ne: 'super-admin' } }).select('+password');
  if (!user) return res.status(404).json({ message: 'User not found' });
  // Customers and businesses follow the sign-up rule (minimum length only).
  const weak = require('../utils/credentials').signupPasswordProblem(password);
  if (weak) return res.status(400).json({ message: weak });
  user.password = await hashPassword(password);
  user.sessionVersion += 1;
  await user.save();
  broadcastPlatform('user');
  return res.json({ user: { _id: user._id, email: user.email, status: user.status } });
};

exports.listBookings = async (req, res) => res.json({ bookings: await Booking.find().populate('company', 'name').populate('customer', 'name email').sort({ createdAt: -1 }).limit(500).lean() });
exports.listPayments = async (req, res) => {
  const [payments, companyRevenue, [totals = {}] = [], paymentCount] = await Promise.all([
    Payment.find().populate('company', 'name city').populate('customer', 'name email').populate('booking', 'reference').sort({ createdAt: -1 }).limit(500).lean(),
    Payment.aggregate([
      { $match: { status: 'recorded' } },
      { $group: { _id: '$company', revenue: { $sum: '$amount' }, payments: { $sum: 1 } } },
      { $sort: { revenue: -1 } },
      { $limit: 500 },
      { $lookup: { from: 'companies', localField: '_id', foreignField: '_id', as: 'company' } },
      { $unwind: '$company' },
      { $project: { _id: 0, companyId: '$_id', company: { _id: '$company._id', name: '$company.name', city: '$company.city' }, revenue: 1, payments: 1 } },
    ]),
    // Platform totals cover every payment, not only the ledger rows returned.
    Payment.aggregate([
      { $match: { status: 'recorded' } },
      { $group: { _id: null, revenue: { $sum: '$amount' }, recorded: { $sum: 1 }, companies: { $addToSet: '$company' } } },
      { $project: { _id: 0, revenue: 1, recorded: 1, companies: { $size: '$companies' } } },
    ]),
    Payment.countDocuments(),
  ]);
  return res.json({ payments, companyRevenue, totals: { revenue: totals.revenue || 0, recorded: totals.recorded || 0, companies: totals.companies || 0, payments: paymentCount } });
};

exports.setCompanyListing = async (req, res) => {
  if (typeof req.body.clientListed !== 'boolean') return res.status(400).json({ message: 'clientListed must be true or false' });
  const company = await Company.findByIdAndUpdate(req.params.id, { clientListed: req.body.clientListed }, { new: true });
  if (!company) return res.status(404).json({ message: 'Company not found' });
  broadcastMarketplace('company-listing', company._id);
  broadcastPlatform('company-listing');
  return res.json({ company });
};
exports.listSupport = async (req, res) => res.json({ requests: await SupportRequest.find().populate('createdBy', 'name email role').sort({ createdAt: -1 }).lean() });
exports.setSupportStatus = async (req, res) => {
  const status = req.body.status;
  if (!['open', 'resolved'].includes(status)) return res.status(400).json({ message: 'Invalid support status' });
  const request = await SupportRequest.findByIdAndUpdate(req.params.id, { status, resolvedAt: status === 'resolved' ? new Date() : null }, { new: true });
  if (!request) return res.status(404).json({ message: 'Support request not found' });
  return res.json({ request });
};

/** Email the Super Admin's reply to the person who wrote in, and keep it on the request. */
exports.replySupport = async (req, res) => {
  const { sendEmail, escapeHtml, brandEmail } = require('../utils/mailer');
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (message.length < 2 || !/\p{L}{2}/u.test(message)) return res.status(400).json({ message: 'Write a reply first' });
  if (message.length > 4000) return res.status(400).json({ message: 'Keep the reply under 4,000 characters' });
  const request = await SupportRequest.findById(req.params.id).populate('createdBy', 'name email');
  if (!request) return res.status(404).json({ message: 'Support request not found' });
  const to = normalizeEmail(String(request.contactEmail || request.createdBy?.email || ''));
  const name = request.contactName || request.createdBy?.name || '';
  // Email when it is set up; the reply is saved either way so the request can be resolved.
  let result = { delivered: false, reason: 'This message has no email address' };
  if (to) try {
    result = await sendEmail({
      to,
      subject: `Re: ${request.subject}`,
      html: brandEmail(`<p>Hello ${escapeHtml(name.split(' ')[0] || 'there')},</p><p style="line-height:1.7;color:#374C6B;white-space:pre-line">${escapeHtml(message)}</p><p style="margin-top:24px;color:#506480">Dastak Support</p><div style="margin-top:24px;padding:12px 16px;border-left:3px solid #DBE7F2;color:#506480;font-size:13px"><p style="margin:0 0 6px"><b>Your message:</b></p><p style="margin:0;white-space:pre-line">${escapeHtml(request.message.slice(0, 1500))}</p></div>`),
    });
  } catch (error) {
    result = { delivered: false, reason: /535|credential|auth/i.test(String(error.message)) ? 'the email login was refused' : 'the email could not be sent' };
  }
  request.replies.push({ message, by: req.user._id, byEmail: req.user.email, to: to || '', delivered: Boolean(result.delivered), sentAt: new Date() });
  await request.save();
  return res.json({ request, delivered: Boolean(result.delivered), notice: result.delivered ? '' : `Reply saved, but no email was sent (${result.reason || 'email is not set up'})` });
};

exports.updateAdminProfile = async (req, res) => {
  const admin = await User.findById(req.user._id).select('+password');
  if (!admin) return res.status(404).json({ message: 'Super Admin account not found' });

  const requestedEmail = normalizeEmail(String(req.body.email || admin.email));
  if (!requestedEmail) return res.status(400).json({ message: 'Enter a valid Admin email address' });
  if (requestedEmail !== admin.email && await User.exists({ email: requestedEmail, _id: { $ne: admin._id } })) {
    return res.status(409).json({ message: 'That email address is already in use' });
  }

  const wantsPasswordChange = Boolean(req.body.currentPassword || req.body.newPassword);
  if (wantsPasswordChange) {
    if (!req.body.currentPassword || !req.body.newPassword) return res.status(400).json({ message: 'Both current and new password are required' });
    const weak = await newPasswordProblem(String(req.body.newPassword), { email: admin.email, name: admin.name });
    if (weak) return res.status(400).json({ message: weak });
    if (!(await verifyPassword(req.body.currentPassword, admin.password))) return res.status(400).json({ message: 'Current password is incorrect' });
    admin.password = await hashPassword(req.body.newPassword);
  }

  const emailChanged = requestedEmail !== admin.email;
  const identityChanged = emailChanged || wantsPasswordChange;
  admin.email = requestedEmail;
  if (identityChanged) admin.sessionVersion += 1;
  await admin.save();
  req.user = admin;
  const token = issueSession(res, admin, 'dastak_admin_session');
  return res.json({ token, user: publicUser(admin) });
};

