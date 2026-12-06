// Heading-aware chunker: ~1,600 characters (~400 tokens) per chunk with ~12%
// overlap. FAQs and services are always one chunk each.
const TARGET = 1600;
const OVERLAP = 200;

function normalize(text) {
  return String(text || '').replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/** Split into sections at markdown-style headings or ALL-CAPS heading lines. */
function sections(text) {
  const lines = normalize(text).split('\n');
  const out = [];
  let current = { heading: '', lines: [] };
  for (const line of lines) {
    const isHeading = /^#{1,6}\s+\S/.test(line) || (/^[A-Z0-9][A-Z0-9 &/,-]{3,60}:?$/.test(line.trim()) && line.trim().length < 60);
    if (isHeading && current.lines.join('').trim()) {
      out.push(current);
      current = { heading: line.replace(/^#+\s*/, '').trim(), lines: [] };
    } else if (isHeading) current.heading = line.replace(/^#+\s*/, '').trim();
    else current.lines.push(line);
  }
  if (current.lines.join('').trim() || current.heading) out.push(current);
  return out;
}

function splitLong(text, target = TARGET, overlap = OVERLAP) {
  if (text.length <= target) return [text];
  const sentences = text.split(/(?<=[.!?۔])\s+|\n+/);
  const chunks = [];
  let buffer = '';
  for (const sentence of sentences) {
    if ((buffer + ' ' + sentence).length > target && buffer) {
      chunks.push(buffer.trim());
      buffer = buffer.slice(-overlap) + ' ' + sentence;
    } else buffer = buffer ? `${buffer} ${sentence}` : sentence;
    while (buffer.length > target * 1.5) { // one giant sentence
      chunks.push(buffer.slice(0, target).trim());
      buffer = buffer.slice(target - overlap);
    }
  }
  if (buffer.trim()) chunks.push(buffer.trim());
  return chunks;
}

/** Text → [{ text, position }], each prefixed with its section heading. */
function chunkText(text, { title = '' } = {}) {
  const result = [];
  for (const section of sections(text)) {
    const body = section.lines.join('\n').trim();
    if (!body) continue;
    const prefix = [title, section.heading].filter(Boolean).join(' › ');
    for (const piece of splitLong(body)) result.push({ text: prefix ? `${prefix}\n${piece}` : piece, position: result.length });
  }
  return result;
}

module.exports = { chunkText, normalize, splitLong, TARGET, OVERLAP };
