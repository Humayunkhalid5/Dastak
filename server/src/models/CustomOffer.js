const mongoose = require('mongoose');

// A special option and price a business makes for one customer, usually after
// talking in chat (for example "Road marking, 1 metre only, PKR 1,800").
// The customer books it like any service and pays that exact price by Raast.
const customOfferSchema = new mongoose.Schema({
  reference: { type: String, required: true, unique: true },
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  // The conversation it was made in, if any.
  conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', default: null },
  basedOn: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', default: null },
  title: { type: String, required: true, trim: true, maxlength: 120 },
  details: { type: String, default: '', trim: true, maxlength: 1000 },
  quantity: { type: Number, default: 1, min: 1, max: 999 },
  unit: { type: String, default: '', trim: true, maxlength: 40 },
  // Price for the whole offer (not per unit), in PKR.
  price: { type: Number, required: true, min: 1, max: 10_000_000 },
  status: { type: String, enum: ['open', 'booked', 'withdrawn', 'expired'], default: 'open', index: true },
  booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', default: null },
  expiresAt: { type: Date, required: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
}, { timestamps: true });

customOfferSchema.index({ customer: 1, company: 1, status: 1 });

module.exports = mongoose.models.CustomOffer || mongoose.model('CustomOffer', customOfferSchema);
