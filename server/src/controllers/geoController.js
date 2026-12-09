// "Use my location": turns the phone's coordinates into a street address.
// The browser cannot call OpenStreetMap's free Nominatim service reliably
// (it needs an identifying User-Agent, and some networks block it), so the API
// asks on the customer's behalf and remembers recent answers.
// Nominatim's usage policy: at most 1 request a second, identify the app, cache.
const cache = new Map(); // "lat,lng" rounded to ~10 m -> { address, at }
const CACHE_MS = 24 * 60 * 60 * 1000;
let lastCall = 0;

const ENDPOINT = process.env.GEOCODER_URL || 'https://nominatim.openstreetmap.org/reverse';

function shortAddress(data) {
  const a = data?.address || {};
  const parts = [
    [a.house_number, a.road].filter(Boolean).join(' '),
    a.neighbourhood || a.suburb || a.quarter,
    a.city || a.town || a.village || a.county,
  ].filter(Boolean);
  return parts.length >= 2 ? parts.join(', ') : String(data?.display_name || '').split(',').slice(0, 4).join(',').trim();
}

exports.reverse = async (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return res.status(400).json({ message: 'Invalid coordinates' });
  }
  const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return res.json({ address: hit.address, city: hit.city, cached: true });

  // Space calls out to respect the free service's limit.
  const wait = 1100 - (Date.now() - lastCall);
  if (wait > 0) await new Promise((resolve) => { setTimeout(resolve, wait); });
  lastCall = Date.now();
  try {
    const url = `${ENDPOINT}?lat=${lat}&lon=${lng}&format=jsonv2&addressdetails=1&accept-language=en`;
    const response = await fetch(url, {
      headers: { 'User-Agent': 'Dastak/1.0 (booking address lookup)', Accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) throw new Error(`geocoder ${response.status}`);
    const data = await response.json();
    const address = shortAddress(data);
    if (!address) throw new Error('no address');
    const city = data.address?.city || data.address?.town || data.address?.village || '';
    if (cache.size > 5000) cache.clear();
    cache.set(key, { address, city, at: Date.now() });
    return res.json({ address, city });
  } catch {
    // The coordinates still reach the business; the customer can type the address.
    return res.status(502).json({ message: 'Could not look up the street address. Your exact location is still attached; add the house and street.' });
  }
};
