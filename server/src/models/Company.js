const mongoose = require('mongoose');

const companySchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 140 },
  slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  description: { type: String, default: '', maxlength: 1200 },
  businessCategory: { type: String, default: 'field-services', index: true },
  // Subset of the category's fulfilment types this business offers (empty = all of them).
  fulfillmentOptions: [{ type: String, enum: ['onsite', 'delivery', 'pickup', 'instore', 'remote'] }],
  deliveryFee: { type: Number, default: 0, min: 0, max: 100000 },
  // Used only by the built-in demonstration catalogue migration. It is never
  // applied to a company created by a real owner.
  seedProfileVersion: { type: Number, default: 0, select: false },
  registrationNumber: { type: String, default: '', trim: true },
  email: { type: String, required: true, lowercase: true, trim: true },
  phone: { type: String, default: '', trim: true },
  location: { type: String, default: '', trim: true },
  city: { type: String, required: true, trim: true, index: true },
  province: { type: String, default: '' },
  country: { type: String, default: 'Pakistan' },
  areas: [{ type: String, trim: true }],
  logo: { type: String, default: '' },
  businessLicense: {
    name: { type: String, default: '' },
    mimeType: { type: String, default: '' },
    size: { type: Number, default: 0 },
    data: { type: String, default: '', select: false },
    uploadedAt: { type: Date, default: null },
  },
  heroImage: { type: String, default: '' },
  gallery: [{ type: String }],
  rating: { type: Number, default: 0, min: 0, max: 5 },
  reviewCount: { type: Number, default: 0, min: 0 },
  approvalStatus: { type: String, enum: ['pending', 'approved', 'rejected', 'suspended'], default: 'pending', index: true },
  clientListed: { type: Boolean, default: true, index: true },
  approvalVersion: { type: Number, default: 1 },
  approvedAt: { type: Date, default: null },
  // AI assistant settings (Phase 1+). Never sent in public responses.
  // Phase 5.3: plan and AI limits; the Super Admin changes these.
  // WhatsApp Cloud API number connected by Dastak support (Phase 5.9).
  whatsapp: {
    phoneNumberId: { type: String, default: undefined },
    displayPhone: { type: String, default: '' },
    enabled: { type: Boolean, default: false },
  },
  plan: {
    tier: { type: String, enum: ['free', 'pro', 'business'], default: 'free' },
    aiReplyLimit: { type: Number, default: null, min: 0 }, // per-company override of the plan's monthly AI replies
    aiSuspended: { type: Boolean, default: false },
    aiSuspendedReason: { type: String, default: '', maxlength: 300 },
    aiSuspendedAt: { type: Date, default: null },
    renewsAt: { type: Date, default: null },
  },
  // Where Dastak sends this business its share of customer payments (set by the owner).
  payoutAccount: {
    method: { type: String, enum: ['easypaisa', 'jazzcash', 'bank', ''], default: '' },
    accountTitle: { type: String, default: '', trim: true, maxlength: 80 },
    accountNumber: { type: String, default: '', trim: true, maxlength: 40 }, // wallet number or IBAN
    bankName: { type: String, default: '', trim: true, maxlength: 60 },
    updatedAt: { type: Date, default: null },
  },
  aiSettings: {
    enabled: { type: Boolean, default: false },
    mode: { type: String, enum: ['off', 'when_unavailable', 'after_hours', 'ai_first'], default: 'when_unavailable' },
    graceSeconds: { type: Number, default: 90, min: 10, max: 600 },
    takeoverMinutes: { type: Number, default: 30, min: 5, max: 1440 },
    maxAiTurnsPerDay: { type: Number, default: 8, min: 1, max: 100 },
    manualStatus: { type: String, enum: ['auto', 'online', 'busy', 'away'], default: 'auto' },
    timezone: { type: String, default: 'Asia/Karachi' },
    businessHours: [{ _id: false, day: { type: Number, min: 0, max: 6 }, open: String, close: String, closed: Boolean }],
    holidays: [{ _id: false, date: String, label: String }],
    tone: { type: String, enum: ['friendly', 'formal'], default: 'friendly' },
    languages: { type: [String], default: ['en', 'ur', 'roman-ur'] },
    greeting: { type: String, maxlength: 300, default: '' },
    signature: { type: String, maxlength: 120, default: '' },
    awayMessage: { type: String, maxlength: 500, default: '' },
    permissions: {
      sharePrices: { type: Boolean, default: true },
      shareStock: { type: Boolean, default: true },
      stockAsBands: { type: Boolean, default: true },
      shareBookingStatus: { type: Boolean, default: true },
      createBookingDrafts: { type: Boolean, default: false },
    },
    handoffTopics: { type: [String], default: ['refund', 'complaint'] },
    answerWhilePending: { type: Boolean, default: true },
    digest: {
      enabled: { type: Boolean, default: false },
      email: { type: Boolean, default: false },
      hour: { type: Number, default: 8, min: 0, max: 23 },
      lastSentDay: { type: String, default: '' },
    },
    consentAt: { type: Date, default: null },
    // AI auto-dispatch: when nobody from the team is available, the AI gives a waiting
    // job to the technician whose skills fit it best (Smart Dispatch ranking).
    autoDispatch: {
      enabled: { type: Boolean, default: true },
      waitMinutes: { type: Number, default: 10, min: 2, max: 240 },
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  locationCoordinates: {
    type: { type: String, enum: ['Point'], default: 'Point' },
    coordinates: { type: [Number], default: [73.0479, 33.6844] },
  },
}, { timestamps: true });

companySchema.virtual('verified').get(function verified() { return this.approvalStatus === 'approved'; });
companySchema.set('toJSON', { virtuals: true });
companySchema.index({ approvalStatus: 1, city: 1, rating: -1, updatedAt: -1, name: 1 });
companySchema.index({ approvalStatus: 1, rating: -1, updatedAt: -1, name: 1 });
companySchema.index({ locationCoordinates: '2dsphere' });

companySchema.index({ 'whatsapp.phoneNumberId': 1 }, { unique: true, partialFilterExpression: { 'whatsapp.phoneNumberId': { $type: 'string' } } });

module.exports = mongoose.models.Company || mongoose.model('Company', companySchema);
