// No SVG: it is a document that can carry script, and user uploads are shown across the site.
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const LICENSE_TYPES = new Set(['application/pdf', ...IMAGE_TYPES]);
// Voice notes as browsers record them: Chrome/Firefox/Android give WebM or Ogg (Opus), Safari/iPhone gives MP4 (AAC).
const AUDIO_TYPES = new Set(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/aac']);

function parseDataUrl(value, { label, allowedTypes, maxBytes }) {
  const input = String(value || '');
  const match = input.match(/^data:([^;,]+);base64,([A-Za-z0-9+/=\r\n]+)$/);
  if (!match || !allowedTypes.has(match[1])) {
    const error = new Error(`${label} must be an approved file type`);
    error.status = 400;
    throw error;
  }
  const buffer = Buffer.from(match[2], 'base64');
  const bytes = buffer.length;
  if (!bytes || bytes > maxBytes) {
    const error = new Error(`${label} exceeds the ${Math.round(maxBytes / 1024 / 1024)} MB limit`);
    error.status = 413;
    throw error;
  }
  // The declared type must match the file's real contents (a renamed HTML or script file is refused).
  if (!SIGNATURES[match[1]]?.(buffer)) {
    const error = new Error(`${label} is not a real ${match[1].split('/')[1].toUpperCase()} file`);
    error.status = 400;
    throw error;
  }
  return { data: input, mimeType: match[1], size: bytes };
}

const SIGNATURES = {
  'image/png': (buffer) => buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (buffer) => buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff,
  'image/webp': (buffer) => buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP',
  'application/pdf': (buffer) => buffer.subarray(0, 5).toString('latin1') === '%PDF-',
  'audio/webm': (buffer) => buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])),
  'audio/ogg': (buffer) => buffer.subarray(0, 4).toString('latin1') === 'OggS',
  'audio/mp4': (buffer) => buffer.subarray(4, 8).toString('latin1') === 'ftyp',
  'audio/mpeg': (buffer) => buffer.subarray(0, 3).toString('latin1') === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0),
  'audio/aac': (buffer) => buffer[0] === 0xff && (buffer[1] & 0xf6) === 0xf0,
};

function validateLogo(value) {
  return parseDataUrl(value, { label: 'Company logo', allowedTypes: IMAGE_TYPES, maxBytes: 1.5 * 1024 * 1024 });
}

function validateAvatar(value) {
  return parseDataUrl(value, { label: 'Staff picture', allowedTypes: IMAGE_TYPES, maxBytes: 1.5 * 1024 * 1024 });
}

function validateBusinessLicense(value) {
  return parseDataUrl(value, { label: 'Business license', allowedTypes: LICENSE_TYPES, maxBytes: 5 * 1024 * 1024 });
}

function validatePaymentProof(value) {
  return parseDataUrl(value, { label: 'Payment screenshot', allowedTypes: IMAGE_TYPES, maxBytes: 3 * 1024 * 1024 });
}

function validateChatImage(value) {
  return parseDataUrl(value, { label: 'Photo', allowedTypes: IMAGE_TYPES, maxBytes: 4 * 1024 * 1024 });
}

function validateVoiceNote(value) {
  return parseDataUrl(value, { label: 'Voice note', allowedTypes: AUDIO_TYPES, maxBytes: 3 * 1024 * 1024 });
}

module.exports = { validateLogo, validateAvatar, validateBusinessLicense, validatePaymentProof, validateChatImage, validateVoiceNote };
