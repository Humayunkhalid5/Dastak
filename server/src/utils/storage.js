// File storage for uploaded images (logos, cover images, staff pictures).
//
// STORAGE_DRIVER
//   inline (default)  keep today's behaviour: the base64 data URL is stored in MongoDB
//   local             write files to STORAGE_DIR (default server/storage/uploads) and
//                     serve them at <PUBLIC_API_URL>/api/uploads/... (free; fits one VM)
//   s3                any S3-compatible bucket, e.g. Cloudflare R2's free tier.
//                     Needs S3_BUCKET, S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
//                     S3_PUBLIC_URL, and `npm --prefix server install @aws-sdk/client-s3`.
//
// Old base64 values keep working everywhere: an image field may hold either a
// data URL or an https URL, and the client renders both the same way.
// Business licences are private documents and stay inline for now.
const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');

const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'application/pdf': 'pdf', 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/aac': 'aac' };

function storageDriver(env = process.env) {
  const driver = String(env.STORAGE_DRIVER || 'inline').trim().toLowerCase();
  return ['inline', 'local', 's3'].includes(driver) ? driver : 'inline';
}

function localDir(env = process.env) {
  return path.resolve(env.STORAGE_DIR || path.join(__dirname, '..', '..', 'storage', 'uploads'));
}

function publicBase(env = process.env) {
  if (storageDriver(env) === 's3') return String(env.S3_PUBLIC_URL || '').replace(/\/$/, '');
  return `${String(env.PUBLIC_API_URL || `http://localhost:${env.PORT || 5000}`).replace(/\/$/, '')}/api/uploads`;
}

/** True when `value` is a URL this storage issued (so it can be saved again unchanged). */
function isStoredUrl(value, env = process.env) {
  const base = publicBase(env);
  return typeof value === 'string' && Boolean(base) && value.startsWith(`${base}/`) && !value.includes('..');
}

function objectKey(folder, parsed) {
  const buffer = Buffer.from(parsed.data.split(',')[1], 'base64');
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 32);
  const safeFolder = String(folder).replace(/[^a-z0-9-]/gi, '') || 'misc';
  return { buffer, key: `${safeFolder}/${hash}.${EXTENSIONS[parsed.mimeType] || 'bin'}` };
}

let s3Client;
function s3() {
  if (!s3Client) {
    let sdk;
    try {
      // eslint-disable-next-line global-require
      sdk = require('@aws-sdk/client-s3');
    } catch {
      throw new Error('STORAGE_DRIVER=s3 needs `npm --prefix server install @aws-sdk/client-s3`');
    }
    s3Client = {
      sdk,
      client: new sdk.S3Client({
        region: process.env.S3_REGION || 'auto',
        endpoint: process.env.S3_ENDPOINT,
        credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY },
      }),
    };
  }
  return s3Client;
}

/**
 * Persist a validated upload ({ data, mimeType, size } from utils/uploads.js).
 * Returns the string to save on the document: the data URL (inline) or a URL.
 */
async function storeUpload(parsed, folder, env = process.env) {
  const driver = storageDriver(env);
  if (driver === 'inline') return parsed.data;
  const { buffer, key } = objectKey(folder, parsed);
  if (driver === 'local') {
    const target = path.join(localDir(env), key);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, buffer);
  } else {
    const { sdk, client } = s3();
    await client.send(new sdk.PutObjectCommand({
      Bucket: env.S3_BUCKET, Key: key, Body: buffer, ContentType: parsed.mimeType, CacheControl: 'public, max-age=31536000, immutable',
    }));
  }
  return `${publicBase(env)}/${key}`;
}

/**
 * For image fields: keep a URL we already issued, otherwise validate the new
 * data URL with `validate` and store it.
 */
async function acceptImage(value, validate, folder, env = process.env) {
  if (isStoredUrl(value, env)) return value;
  return storeUpload(validate(value), folder, env);
}

module.exports = { storageDriver, localDir, publicBase, isStoredUrl, storeUpload, acceptImage };
