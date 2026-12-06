const crypto = require('crypto');
const Technician = require('../models/Technician');
const Booking = require('../models/Booking');
const Review = require('../models/Review');
const { pick } = require('../utils/http');
const { validateAvatar } = require('../utils/uploads');
const { acceptImage } = require('../utils/storage');
const { broadcastMarketplace } = require('../socket');

async function updateTechnicianRating(technicianId) {
  if (!technicianId) return null;
  const [summary] = await Review.aggregate([
    { $match: { published: true } },
    { $lookup: { from: 'bookings', localField: 'booking', foreignField: '_id', as: 'booking' } },
    { $unwind: '$booking' },
    { $match: { 'booking.technician': technicianId } },
    { $group: { _id: '$booking.technician', rating: { $avg: '$rating' }, completedJobs: { $sum: 1 } } },
  ]);
  const rating = summary?.rating ? Number(summary.rating.toFixed(1)) : 0;
  await Technician.updateOne({ _id: technicianId }, { rating });
  return { rating, reviewCount: summary?.completedJobs || 0 };
}

async function refreshCompanyTechnicianRatings(companyId) {
  const summaries = await Review.aggregate([
    { $match: { company: companyId, published: true } },
    { $lookup: { from: 'bookings', localField: 'booking', foreignField: '_id', as: 'booking' } },
    { $unwind: '$booking' },
    { $match: { 'booking.technician': { $ne: null } } },
    { $group: { _id: '$booking.technician', rating: { $avg: '$rating' }, reviewCount: { $sum: 1 } } },
  ]);
  await Promise.all(summaries.map((summary) => Technician.updateOne(
    { _id: summary._id, company: companyId },
    { rating: Number(summary.rating.toFixed(1)) },
  )));
  return summaries.reduce((map, summary) => ({ ...map, [String(summary._id)]: summary.reviewCount }), {});
}

exports.getTechnicians = async (req, res) => {
  const reviewCounts = await refreshCompanyTechnicianRatings(req.company._id);
  const technicians = await Technician.find({ company: req.company._id }).sort({ name: 1 }).lean();
  return res.json({ technicians: technicians.map((technician) => ({ ...technician, reviewCount: reviewCounts[String(technician._id)] || 0 })) });
};

exports.createTechnician = async (req, res) => {
  const data = pick(req.body, ['name', 'role', 'phone', 'email', 'experienceYears', 'status', 'avatar', 'skills']);
  if (data.avatar) data.avatar = await acceptImage(data.avatar, validateAvatar, 'avatars');
  const technician = await Technician.create({ ...data, company: req.company._id, techId: `TECH-${crypto.randomInt(100000, 999999)}` });
  broadcastMarketplace('technician', req.company._id);
  return res.status(201).json({ technician });
};

exports.updateTechnician = async (req, res) => {
  const updates = pick(req.body, ['name', 'role', 'phone', 'email', 'experienceYears', 'status', 'avatar', 'skills']);
  if (updates.avatar) updates.avatar = await acceptImage(updates.avatar, validateAvatar, 'avatars');
  const technician = await Technician.findOneAndUpdate({ _id: req.params.id, company: req.company._id }, updates, { new: true, runValidators: true });
  if (!technician) return res.status(404).json({ message: 'Technician not found' });
  broadcastMarketplace('technician', req.company._id);
  return res.json({ technician });
};

exports.deleteTechnician = async (req, res) => {
  const active = await Booking.exists({ technician: req.params.id, company: req.company._id, status: { $in: ['Assigned', 'En Route', 'Arrived', 'In Progress'] } });
  if (active) return res.status(409).json({ message: 'Technician cannot be deleted while assigned to an active booking' });
  const technician = await Technician.findOneAndDelete({ _id: req.params.id, company: req.company._id });
  if (!technician) return res.status(404).json({ message: 'Technician not found' });
  broadcastMarketplace('technician', req.company._id);
  return res.status(204).end();
};

exports.updateTechnicianRating = updateTechnicianRating;
exports.refreshCompanyTechnicianRatings = refreshCompanyTechnicianRatings;
