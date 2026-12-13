const crypto = require('crypto');
const Customer = require('../models/Customer');
const Booking = require('../models/Booking');
const mongoose = require('mongoose');
const { pick } = require('../utils/http');
const { personNameProblem, changedPhoneProblem, emailProblem, textProblem, firstProblem, normalizeEmail, cleanName } = require('../utils/credentials');

/** Checks a customer's fields; `current` is the saved record when editing. Returns an error message or null. */
function customerProblem(data, current = null) {
  if (['name', 'email', 'phone', 'address', 'status'].some((key) => data[key] !== undefined && typeof data[key] !== 'string')) return 'Some fields have an invalid format';
  return firstProblem(
    (!current || data.name !== undefined) && (!current || data.name !== current.name) ? personNameProblem(data.name, 'Full name') : null,
    data.email !== undefined && data.email !== current?.email ? emailProblem(data.email) : null,
    data.phone !== undefined ? changedPhoneProblem(data.phone, current?.phone) : null,
    textProblem(data.address, { label: 'Address', max: 300 }),
    data.status !== undefined && !['Active', 'Inactive'].includes(data.status) ? 'Status must be Active or Inactive' : null,
  );
}

function cleanCustomer(data) {
  if (data.name !== undefined) data.name = cleanName(data.name);
  if (data.email) data.email = normalizeEmail(data.email) || data.email.trim().toLowerCase();
  if (data.phone !== undefined) data.phone = data.phone.trim();
  if (data.address !== undefined) data.address = data.address.trim();
  return data;
}

// Job counts and spend are derived from real bookings so the directory is
// always accurate (the stored totals are only used for imported records).
exports.getCustomers = async (req, res) => {
  const [customers, stats] = await Promise.all([
    Customer.find({ company: req.company._id }).sort({ updatedAt: -1 }).lean(),
    Booking.aggregate([
      { $match: { company: req.company._id, 'serviceSnapshot.category': { $ne: 'Inquiry' } } },
      { $group: {
        _id: { $toLower: '$customerEmail' },
        bookings: { $sum: 1 },
        completed: { $sum: { $cond: [{ $in: ['$status', ['Completed', 'Paid']] }, 1, 0] } },
        spent: { $sum: { $cond: [{ $eq: ['$status', 'Paid'] }, '$pricing.finalTotal', 0] } },
        lastBookingAt: { $max: '$createdAt' },
      } },
    ]),
  ]);
  const byEmail = new Map(stats.map((row) => [row._id, row]));
  return res.json({
    customers: customers.map((customer) => {
      const row = byEmail.get(String(customer.email || '').toLowerCase());
      return row
        ? { ...customer, totalBookings: row.bookings, totalJobs: row.completed, totalSpent: row.spent, lastBookingAt: row.lastBookingAt }
        : { ...customer, totalBookings: customer.totalJobs || 0 };
    }),
  });
};

exports.createCustomer = async (req, res) => {
  const data = pick(req.body, ['name', 'email', 'phone', 'address', 'status']);
  const problem = customerProblem(data);
  if (problem) return res.status(400).json({ message: problem });
  cleanCustomer(data);
  const customer = await Customer.create({ ...data, company: req.company._id, customerId: `CUST-${crypto.randomInt(100000, 999999)}` });
  return res.status(201).json({ customer });
};

exports.updateCustomer = async (req, res) => {
  const updates = pick(req.body, ['name', 'email', 'phone', 'address', 'status']);
  const current = mongoose.isValidObjectId(req.params.id) ? await Customer.findOne({ _id: req.params.id, company: req.company._id }).lean() : null;
  if (!current) return res.status(404).json({ message: 'Customer not found' });
  const problem = customerProblem(updates, current);
  if (problem) return res.status(400).json({ message: problem });
  cleanCustomer(updates);
  const customer = await Customer.findOneAndUpdate({ _id: req.params.id, company: req.company._id }, updates, { new: true, runValidators: true });
  if (!customer) return res.status(404).json({ message: 'Customer not found' });
  return res.json({ customer });
};

exports.deleteCustomer = async (req, res) => {
  const customer = await Customer.findOneAndDelete({ _id: req.params.id, company: req.company._id });
  if (!customer) return res.status(404).json({ message: 'Customer not found' });
  return res.status(204).end();
};
