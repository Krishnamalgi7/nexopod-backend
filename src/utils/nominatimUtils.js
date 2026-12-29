
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_REQUEST_INTERVAL_MS = 1100;

const localityCache = new Map();
let lastNominatimRequestAt = 0;
let requestQueue = Promise.resolve();

const getCoordinateKey = (latitude, longitude) =>
  `${latitude.toFixed(4)},${longitude.toFixed(4)}`;

const getCachedLocality = (latitude, longitude) => {
  const key = getCoordinateKey(latitude, longitude);
  const cached = localityCache.get(key);

  if (!cached) return undefined;

  if (Date.now() - cached.timestamp > CACHE_TTL_MS) {
    localityCache.delete(key);
    return undefined;
  }

  return cached.locality;
};

const setCachedLocality = (latitude, longitude, locality) => {
  const key = getCoordinateKey(latitude, longitude);

  localityCache.set(key, {
    locality,
    timestamp: Date.now(),
  });
};

const fetchNominatimLocality = async (latitude, longitude) => {
  const cached = getCachedLocality(latitude, longitude);

  if (cached !== undefined) {
  console.log("[Nominatim] Cache hit:", getCoordinateKey(latitude, longitude));
  return cached;
}

  const request = requestQueue.then(async () => {
    // Check again because an earlier queued request may have cached it.
    const cachedAgain = getCachedLocality(latitude, longitude);

    if (cachedAgain !== undefined) return cachedAgain;

    const waitTime = Math.max(
      0,
      MIN_REQUEST_INTERVAL_MS - (Date.now() - lastNominatimRequestAt),
    );

    if (waitTime > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitTime));
    }

    lastNominatimRequestAt = Date.now();

console.log(
  "[Nominatim] External request:",
  getCoordinateKey(latitude, longitude),
);

const url = new URL("https://nominatim.openstreetmap.org/reverse");
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("lat", String(latitude));
    url.searchParams.set("lon", String(longitude));
    url.searchParams.set("zoom", "16");
    url.searchParams.set("addressdetails", "1");

    const response = await fetch(url.toString(), {
      headers: {
        "User-Agent": "NexoPod/1.0 (customer location lookup)",
      },
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      throw new Error(`Nominatim returned HTTP ${response.status}`);
    }

    const result = await response.json();
    const address = result.address || {};

    const locality =
      address.suburb ||
      address.neighbourhood ||
      address.city_district ||
      address.town ||
      address.city ||
      address.village ||
      address.county ||
      null;

    setCachedLocality(latitude, longitude, locality);

    return locality;
  });

  // Keep the queue usable even if one request fails.
  requestQueue = request.catch(() => {});

  return request;
};

module.exports = {
  fetchNominatimLocality,
};
