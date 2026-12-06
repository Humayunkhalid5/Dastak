// Plain text from uploaded knowledge files (PDF, Word .docx, text/markdown).
const MAX_TEXT = 200_000;

async function extractText({ buffer, mimeType, name = '' }) {
  const lower = name.toLowerCase();
  if (mimeType === 'application/pdf' || lower.endsWith('.pdf')) {
    const { extractText: pdfText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { text } = await pdfText(pdf, { mergePages: true });
    return String(text || '').slice(0, MAX_TEXT);
  }
  if (mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || lower.endsWith('.docx')) {
    const mammoth = require('mammoth');
    const { value } = await mammoth.extractRawText({ buffer });
    return String(value || '').slice(0, MAX_TEXT);
  }
  if (/^text\//.test(mimeType) || /\.(txt|md|csv)$/.test(lower)) return buffer.toString('utf8').slice(0, MAX_TEXT);
  const error = new Error('Upload a PDF, Word (.docx) or text file');
  error.status = 400;
  throw error;
}

module.exports = { extractText, MAX_TEXT };
