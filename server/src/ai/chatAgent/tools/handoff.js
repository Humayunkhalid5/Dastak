const { z } = require('zod');

const requestHuman = {
  name: 'request_human',
  description: 'Hand the conversation to the business\'s team. Use when the customer asks for a person, is upset, raises a refund/complaint or a topic the business wants handled by staff, or when you cannot answer with the other tools.',
  input: z.object({
    reason: z.string().trim().max(120).default('needs_staff'),
    summary: z.string().trim().max(300).default(''),
    urgency: z.enum(['low', 'normal', 'high']).default('normal'),
  }),
  parameters: {
    type: 'object',
    properties: {
      reason: { type: 'string', description: 'Short reason, e.g. refund, complaint, unknown_answer, customer_request' },
      summary: { type: 'string', description: 'One sentence for the team: what the customer needs' },
      urgency: { type: 'string', enum: ['low', 'normal', 'high'] },
    },
    required: ['reason', 'summary'],
  },
  async handler(ctx, input) {
    ctx.handoff = input; // the orchestrator performs the handoff after the loop
    return { handedOff: true, note: 'The team has been notified. Tell the customer briefly that a person will reply.' };
  },
};

module.exports = { requestHuman };
