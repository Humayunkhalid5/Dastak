const { z } = require('zod');
const { getWorkspace } = require('../../../config/companyWorkspace');
const { fulfillmentOf } = require('../../../config/fulfillment');
const { isOpenAt, nextOpenAt, describeOpening } = require('../availability');

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const noInput = z.object({}).passthrough();

const getCompanyProfile = {
  name: 'get_company_profile',
  description: 'About this business: what it does, city, areas served, how orders are fulfilled (delivery, pickup, on-site...), delivery fee and rating.',
  input: noInput,
  parameters: { type: 'object', properties: {} },
  async handler(ctx) {
    const company = ctx.company;
    const workspace = getWorkspace(company);
    return {
      name: company.name,
      category: workspace.businessCategoryLabel,
      offeringLabel: workspace.offeringLabel,
      description: company.description || '',
      city: company.city,
      areas: company.areas || [],
      fulfillment: (workspace.fulfillment || []).map((type) => ({ type, label: fulfillmentOf(type).label })),
      deliveryFeePKR: workspace.fulfillment?.includes('delivery') ? Number(company.deliveryFee || 0) : undefined,
      rating: company.rating || 0,
    };
  },
};

const getBusinessHours = {
  name: 'get_business_hours',
  description: 'Opening hours for each day, whether the business is open right now, and when it next opens.',
  input: noInput,
  parameters: { type: 'object', properties: {} },
  async handler(ctx) {
    const settings = ctx.company.aiSettings || {};
    const hours = settings.businessHours || [];
    if (!hours.length) return { hoursConfigured: false, note: 'The business has not published opening hours.' };
    const now = ctx.now || new Date();
    const openNow = isOpenAt(settings, now);
    return {
      timezone: settings.timezone || 'Asia/Karachi',
      week: DAYS.map((day, index) => {
        const row = hours.find((entry) => Number(entry.day) === index);
        return { day, hours: !row || row.closed ? 'closed' : `${row.open}–${row.close}` };
      }),
      openNow,
      nextOpening: openNow ? null : describeOpening(nextOpenAt(settings, now), settings, now),
      holidays: (settings.holidays || []).map((holiday) => `${holiday.date}${holiday.label ? ` (${holiday.label})` : ''}`),
    };
  },
};

module.exports = { getCompanyProfile, getBusinessHours };
