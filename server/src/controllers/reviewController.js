const Review = require('../models/Review');
const Booking = require('../models/Booking');
const Company = require('../models/Company');
const { updateTechnicianRating } = require('./technicianController');
const { broadcastMarketplace, broadcastPlatform } = require('../socket');

async function updateCompanyRating(companyId) {
  const [summary] = await Review.aggregate([
    { $match: { company: companyId, published: true } },
    { $group: { _id: '$company', rating: { $avg: '$rating' }, reviewCount: { $sum: 1 } } },
  ]);
  await Company.updateOne({ _id: companyId }, { rating: summary?.rating || 0, reviewCount: summary?.reviewCount || 0 });
}

exports.createReview = async (req, res) => {
  const booking = await Booking.findOne({ _id: req.body.bookingId || req.body.booking, customer: req.user._id, status: { $in: ['Completed', 'Paid'] } });
  if (!booking) return res.status(404).json({ message: 'Completed booking not found' });
  if (await Review.exists({ booking: booking._id })) return res.status(409).json({ message: 'This booking has already been reviewed' });
  const rating = Number(req.body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ message: 'Choose a rating from 1 to 5 stars' });
  if (String(req.body.comment || req.body.review || '').trim().length > 1500) return res.status(400).json({ message: 'Keep your review under 1,500 characters' });
  const review = await Review.create({
    customer: req.user._id,
    company: booking.company,
    booking: booking._id,
    rating,
    comment: String(req.body.comment || req.body.review || '').trim(),
  });
  await updateCompanyRating(booking.company);
  if (booking.technician) await updateTechnicianRating(booking.technician);
  const io = req.app.get('io');
  if (io) {
    io.to(`company:${booking.company}`).emit('review:created', { reviewId: String(review._id), bookingId: String(booking._id) });
    io.to(`customer:${booking.customer}`).emit('review:created', { reviewId: String(review._id), bookingId: String(booking._id) });
  }
  broadcastMarketplace('review', booking.company);
  broadcastPlatform('review');
  return res.status(201).json({ review });
};

exports.getMyReviews = async (req, res) => {
  const filter = req.user.role === 'customer' ? { customer: req.user._id } : { company: req.company._id };
  const reviews = await Review.find(filter).populate('customer', 'name avatar').populate('company', 'name logo').populate('booking', 'serviceSnapshot technician').sort({ createdAt: -1 }).lean();
  return res.json({ reviews });
};

exports.getCompanyReviews = async (req, res) => {
  const reviews = await Review.find({ company: req.params.companyId, published: true }).populate('customer', 'name avatar').sort({ createdAt: -1 }).lean();
  return res.json({ reviews });
};

exports.replyToReview = async (req, res) => {
  const text = String(req.body.reply || '').trim();
  if (!text) return res.status(400).json({ message: 'Reply is required' });
  if (text.length > 1500) return res.status(400).json({ message: 'Keep your reply under 1,500 characters' });
  const review = await Review.findOneAndUpdate({ _id: req.params.id, company: req.company._id }, { reply: { text, repliedAt: new Date() } }, { new: true });
  if (!review) return res.status(404).json({ message: 'Review not found' });
  const io = req.app.get('io');
  if (io) {
    io.to(`customer:${review.customer}`).emit('review:updated', { reviewId: String(review._id) });
    io.to(`company:${review.company}`).emit('review:updated', { reviewId: String(review._id) });
  }
  broadcastPlatform('review');
  return res.json({ review });
};
