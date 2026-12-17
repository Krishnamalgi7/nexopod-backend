const createSlug = (name) => {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 50) || "store"
  );
};

// Validate Google Maps URL.
const isValidGoogleMapsLink = (value) => {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();

    const allowedHosts = [
      "maps.app.goo.gl",
      "goo.gl",
      "maps.google.com",
      "google.com",
      "www.google.com",
      "google.co.in",
      "www.google.co.in",
    ];

    const isGoogleMapsDomain = allowedHosts.includes(hostname);

    return ["http:", "https:"].includes(url.protocol) && isGoogleMapsDomain;
  } catch {
    return false;
  }
};

// Validate latitude and longitude ranges.
const isValidCoordinates = (latitude, longitude) => {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  );
};

// Extract explicit coordinates from a Google Maps URL.
const extractCoordinatesFromGoogleMapsLink = (value) => {
  try {
    if (!isValidGoogleMapsLink(value)) {
      return null;
    }

    const url = new URL(value);

    const coordinateCandidates = [
      url.searchParams.get("q"),
      url.searchParams.get("query"),
      url.searchParams.get("ll"),
    ];

    for (const candidate of coordinateCandidates) {
      if (!candidate) continue;

      const match = candidate.match(
        /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/,
      );

      if (!match) continue;

      const latitude = Number(match[1]);
      const longitude = Number(match[2]);

      if (isValidCoordinates(latitude, longitude)) {
        return {
          type: "Point",
          coordinates: [longitude, latitude],
        };
      }
    }

    // Explicit Google Maps place/pin coordinates.
    const placeMatch = url.href.match(
      /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
    );

    if (placeMatch) {
      const latitude = Number(placeMatch[1]);
      const longitude = Number(placeMatch[2]);

      if (isValidCoordinates(latitude, longitude)) {
        return {
          type: "Point",
          coordinates: [longitude, latitude],
        };
      }
    }

    // Explicit Google Maps coordinates in !1dLONGITUDE!2dLATITUDE format.
    const alternatePlaceMatch = url.href.match(
      /!1d(-?\d+(?:\.\d+)?)!2d(-?\d+(?:\.\d+)?)/,
    );

    if (alternatePlaceMatch) {
      const longitude = Number(alternatePlaceMatch[1]);
      const latitude = Number(alternatePlaceMatch[2]);

      if (isValidCoordinates(latitude, longitude)) {
        return {
          type: "Point",
          coordinates: [longitude, latitude],
        };
      }
    }

    return null;
  } catch {
    return null;
  }
};

// Resolve shortened Google Maps links without using a Maps API.
const resolveCoordinatesFromGoogleMapsLink = async (value) => {
  try {
    if (!isValidGoogleMapsLink(value)) {
      return null;
    }

    // First check whether the original URL already has coordinates.
    const directLocation = extractCoordinatesFromGoogleMapsLink(value);

    if (directLocation) {
      return directLocation;
    }

    let currentUrl = new URL(value);

    // Only shortened Google Maps domains need redirect resolution.
    const shortLinkHosts = ["maps.app.goo.gl", "goo.gl"];

    if (!shortLinkHosts.includes(currentUrl.hostname.toLowerCase())) {
      return null;
    }

    const maxRedirects = 5;

    for (let i = 0; i < maxRedirects; i++) {
      // Validate every redirect destination before requesting it.
      if (
        currentUrl.protocol !== "https:" ||
        !isValidGoogleMapsLink(currentUrl.href)
      ) {
        return null;
      }

      const response = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(7000),
        headers: {
          "User-Agent": "NexoPod-StoreLocationResolver/1.0",
        },
      });

      // Redirect response: follow only an allowed Google Maps URL.
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const redirectLocation = response.headers.get("location");

        if (response.body) {
          await response.body.cancel();
        }

        if (!redirectLocation) {
          return null;
        }

        currentUrl = new URL(redirectLocation, currentUrl);
        continue;
      }

      if (response.body) {
        await response.body.cancel();
      }

      // Extract only from the final resolved URL.
      return extractCoordinatesFromGoogleMapsLink(currentUrl.href);
    }

    return null;
  } catch (error) {
    console.warn(
      "[StoreLocation] Google Maps link resolution failed:",
      error.message,
    );

    return null;
  }
};

module.exports = {
  createSlug,
  isValidGoogleMapsLink,
  extractCoordinatesFromGoogleMapsLink,
  resolveCoordinatesFromGoogleMapsLink,
};
