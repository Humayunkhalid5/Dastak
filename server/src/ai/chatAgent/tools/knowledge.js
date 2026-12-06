const { z } = require('zod');

// Phase 3: retrieval over the company's FAQs, policies and documents.
const searchKnowledge = {
  name: 'search_knowledge',
  description: 'Search this business\'s FAQs, policies (delivery, cancellation, warranty, payment) and documents. Use for questions the catalogue and hours do not answer.',
  input: z.object({ query: z.string().trim().min(1).max(300) }),
  parameters: { type: 'object', properties: { query: { type: 'string', description: 'The question, in the customer\'s words' } }, required: ['query'] },
  async handler(ctx, input) {
    const { retrieve } = require('../../rag/retriever');
    const hits = await retrieve({ companyId: ctx.company._id, query: input.query, limit: 4 });
    ctx.sources.push(...hits.map((hit) => ({ type: hit.sourceType, id: String(hit.sourceId || hit._id), title: hit.sourceTitle })));
    if (!hits.length) ctx.knowledgeMiss = input.query;
    return {
      results: hits.map((hit) => ({ source: hit.sourceTitle, type: hit.sourceType, text: hit.text })),
      note: hits.length ? undefined : 'Nothing in the business\'s knowledge base answers this.',
    };
  },
};

module.exports = { searchKnowledge };
