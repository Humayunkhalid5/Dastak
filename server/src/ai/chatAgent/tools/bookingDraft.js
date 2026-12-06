const { z } = require('zod');
const Service = require('../../../models/Service');
const { wordRegex } = require('./catalogue');

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The assistant prepares a booking; nothing is booked until the customer
// taps "Book this" and confirms it in the normal booking flow.
const createBookingDraft = {
  name: 'create_booking_draft',
  description: 'Prepare a booking or order for the customer to confirm, once they clearly want to book a specific service or product. The customer confirms it themselves; you never book directly.',
  input: z.object({
    serviceName: z.string().trim().min(2).max(200),
    quantity: z.number().int().min(1).max(50).default(1),
    preferredTime: z.string().trim().max(100).default(''),
    notes: z.string().trim().max(500).default(''),
  }),
  parameters: {
    type: 'object',
    properties: {
      serviceName: { type: 'string', description: 'Exact name from search_catalogue' },
      quantity: { type: 'integer', minimum: 1 },
      preferredTime: { type: 'string', description: 'When the customer wants it, in their words' },
      notes: { type: 'string', description: 'Details for the business (address hints, problem description)' },
    },
    required: ['serviceName'],
  },
  enabled: (ctx) => ctx.company.aiSettings?.permissions?.createBookingDrafts === true && Boolean(ctx.customerId),
  async handler(ctx, input) {
    const regex = wordRegex(input.serviceName);
    const exact = new RegExp(`^${escapeRegex(input.serviceName)}$`, 'i');
    const service = await Service.findOne({ company: ctx.company._id, status: 'Active', name: exact }).lean()
      || (regex && await Service.findOne({ company: ctx.company._id, status: 'Active', name: regex }).lean());
    if (!service) return { created: false, note: 'No active item with that name; search the catalogue first.' };
    ctx.bookingDraft = { service: service._id, serviceName: service.name, pricePKR: service.price, quantity: input.quantity, preferredTime: input.preferredTime, notes: input.notes };
    return { created: true, item: service.name, pricePKR: service.price, quantity: input.quantity, note: 'A "Book this" card is shown to the customer; tell them to tap it to confirm.' };
  },
};

module.exports = { createBookingDraft };
