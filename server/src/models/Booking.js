const mongoose = require('mongoose');

const lifecycle = ['Pending', 'Assigned', 'En Route', 'Arrived', 'In Progress', 'Completed', 'Paid', 'Cancelled'];
const bookingSchema = new mongoose.Schema({
  reference: { type: String, required: true, unique: true, index: true },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
  service: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', default: null },
  serviceSnapshot: {
    name: { type: String, required: true },
    category: { type: String, default: '' },
    price: { type: Number, required: true, min: 0 },
    kind: { type: String, default: 'service' },
    unit: { type: String, default: '' },
  },
  technician: { type: mongoose.Schema.Types.ObjectId, ref: 'Technician', default: null },
  customerName: { type: String, required: true },
  customerPhone: { type: String, default: '' },
  // web = Dastak site/app; whatsapp = started from a WhatsApp message (replies go back there).
  channel: { type: String, enum: ['web', 'whatsapp'], default: 'web' },
  // Team member who owns this conversation (Phase 5.6).
  chatAssignee: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  whatsappWaId: { type: String, default: undefined },
  customerEmail: { type: String, default: '' },
  vehicle: {
    label: { type: String, default: '' },
    registration: { type: String, default: '' },
    make: { type: String, default: '' },
    model: { type: String, default: '' },
  },
  materials: [{ name: String, quantity: Number, unitPrice: Number }],
  // Every service or product in this booking (a booking can hold several).
  // The first one is also kept in service/serviceSnapshot for older screens.
  items: [{
    _id: false,
    service: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', default: null },
    offer: { type: mongoose.Schema.Types.ObjectId, ref: 'CustomOffer', default: null },
    name: { type: String, required: true },
    details: { type: String, default: '' },
    category: { type: String, default: '' },
    kind: { type: String, default: 'service' },
    unit: { type: String, default: '' },
    price: { type: Number, required: true, min: 0 },
    quantity: { type: Number, default: 1, min: 1, max: 999 },
    total: { type: Number, required: true, min: 0 },
  }],
  // The customer asked for the work as soon as possible.
  urgent: { type: Boolean, default: false, index: true },
  quantity: { type: Number, default: 1, min: 1, max: 999 },
  fulfillment: {
    type: { type: String, enum: ['onsite', 'delivery', 'pickup', 'instore', 'remote'], default: 'onsite' },
    fee: { type: Number, default: 0, min: 0 },
  },
  pricing: {
    serviceTotal: { type: Number, default: 0 },
    materialsTotal: { type: Number, default: 0 },
    fee: { type: Number, default: 0 },
    tax: { type: Number, default: 0 },
    finalTotal: { type: Number, default: 0 },
  },
  status: { type: String, enum: lifecycle, default: 'Pending', index: true },
  statusHistory: [{ status: { type: String, enum: lifecycle }, at: Date, byRole: String, note: String }],
  scheduledAt: { type: Date, required: true },
  location: { type: String, required: true },
  paymentMethod: { type: String, enum: ['cash', 'card', 'invoice', 'raast'], default: 'cash' },
  // Free Raast / wallet prepayment (src/payments). States: PENDING_PAYMENT -> AWAITING_VERIFICATION
  // -> SERVICE_DELIVERED, or NEEDS_MANUAL_REVIEW / REJECTED / EXPIRED. EXEMPT = the owner's test account.
  raast: {
    state: { type: String, enum: ['PENDING_PAYMENT', 'AWAITING_VERIFICATION', 'NEEDS_MANUAL_REVIEW', 'SERVICE_DELIVERED', 'REJECTED', 'EXPIRED', 'EXEMPT'], default: undefined, index: true },
    baseAmount: Number,
    payableAmount: { type: Number, index: true },
    qrPayload: String,
    demoQr: Boolean,
    expiresAt: Date,
    submittedAt: Date,
    verificationDeadlineAt: Date,
    proof: { tid: String, screenshotUrl: String, note: String, submittedAt: Date },
    transcript: { type: mongoose.Schema.Types.ObjectId, ref: 'PaymentTranscript', default: null },
    receivedAmount: Number,
    tid: String,
    channel: String,
    senderInfo: String,
    verifiedByType: { type: String, enum: ['COMPANY', 'HUMAN_ADMIN', 'AI_AGENT'], default: undefined },
    verifiedById: String,
    aiConfidence: Number,
    aiReasoning: String,
    reviewReason: String,
    rejectedReason: String,
    serviceDeliveredAt: Date,
    attempts: { type: Number, default: 0 },
  },
  paymentStatus: { type: String, enum: ['unpaid', 'pending', 'paid', 'failed'], default: 'unpaid', index: true },
  cancellationReason: { type: String, default: '' },
  cancelledBy: { type: String, enum: ['customer', 'company', 'super-admin', 'system', ''], default: '' },
  // What the customer described when booking (visible to the company).
  notes: { type: String, default: '', maxlength: 2000 },
  // What the AI auto-dispatch did with this booking (only once per booking).
  aiDispatch: {
    at: { type: Date, default: undefined },
    outcome: { type: String, enum: ['assigned', 'accepted', 'no_match'], default: undefined },
    technician: { type: mongoose.Schema.Types.ObjectId, ref: 'Technician', default: undefined },
    detected: { type: [String], default: undefined },
    reason: { type: String, default: undefined },
  },
  idempotencyKey: { type: String },
  tracking: {
    lat: Number,
    lng: Number,
    destination: {
      lat: Number,
      lng: Number,
      label: String,
    },
    etaMinutes: Number,
    vehicleLabel: String,
    updatedAt: Date,
  },
  // Labels for predictive models (Phase 6), filled in automatically as the
  // job moves through its statuses. Never shown to customers.
  outcome: {
    etaPredictedMin: Number,  // ETA given to the customer at dispatch
    etaShadowMin: Number,     // what the learned model would have said
    etaModel: String,
    distanceKm: Number,
    dispatchedAt: Date,
    enRouteAt: Date,
    arrivedAt: Date,
    actualTravelMin: Number,
    startedAt: Date,
    completedAt: Date,
    actualDurationMin: Number,
    durationPredictedMin: Number,
    fromRecommendation: Boolean, // technician picked from the Smart Dispatch ranking
    // 6.3: the assigned technician's Smart Dispatch sub-scores at assignment time,
    // and what the learned ranking thought of the pick (shadow).
    dispatchFeatures: { skillMatchScore: Number, distanceScore: Number, workloadScore: Number, ratingScore: Number, experienceScore: Number, heuristicScore: Number },
    dispatchLearnedScore: Number,
    cancelledAt: Date,
    noShow: Boolean,
    noShowRisk: Number,          // 0-1 score at booking time
  },
}, { timestamps: true });

// Record outcome labels whenever the status changes (every code path saves the booking).
const minutesBetween = (from, to) => (from && to ? Math.round(((to - from) / 60000) * 10) / 10 : undefined);
bookingSchema.pre('save', function recordOutcome(next) {
  if (!this.isModified('status')) return next();
  const now = new Date();
  const outcome = this.outcome || {};
  const set = (key, value) => { if (value !== undefined && value !== null && outcome[key] == null) this.set(`outcome.${key}`, value); };
  switch (this.status) {
    case 'Assigned': set('dispatchedAt', now); if (this.tracking?.etaMinutes) set('etaPredictedMin', this.tracking.etaMinutes); break;
    case 'En Route': set('enRouteAt', now); if (this.tracking?.etaMinutes) set('etaPredictedMin', this.tracking.etaMinutes); break;
    case 'Arrived': {
      set('arrivedAt', now);
      const travel = minutesBetween(outcome.enRouteAt || outcome.dispatchedAt, now);
      if (travel !== undefined && travel >= 0 && travel <= 600) set('actualTravelMin', travel);
      break;
    }
    case 'In Progress': set('startedAt', now); break;
    case 'Completed': {
      set('completedAt', now);
      const duration = minutesBetween(outcome.startedAt || outcome.arrivedAt, now);
      if (duration !== undefined && duration >= 1 && duration <= 24 * 60) set('actualDurationMin', duration);
      break;
    }
    case 'Cancelled':
      set('cancelledAt', now);
      if (/no.?show|not (home|available|present)|did ?n.?t (show|answer)|customer (absent|unavailable)/i.test(this.cancellationReason || '')) this.set('outcome.noShow', true);
      break;
    default: break;
  }
  return next();
});

bookingSchema.index(
  { customer: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
);
bookingSchema.statics.lifecycle = lifecycle;
module.exports = mongoose.models.Booking || mongoose.model('Booking', bookingSchema);
