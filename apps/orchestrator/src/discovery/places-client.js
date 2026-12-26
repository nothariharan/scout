// OpenStreetMap discovery adapter. A provider boundary makes it replaceable.
const NOMINATIM_URL = process.env.OSM_NOMINATIM_URL ?? 'https://nominatim.openstreetmap.org/search';
const OVERPASS_URL = process.env.OSM_OVERPASS_URL ?? 'https://overpass-api.de/api/interpreter';
const USER_AGENT = process.env.OSM_USER_AGENT ?? 'ScoutBuyingAgent/0.1 (+https://github.com/nothariharan/scout)';
const geocodeCaches = new WeakMap();
const GEOCODE_INTERVAL_MS = 1000;
const MAX_SHARED_WAIT_MS = 5000;
let lastGeocodeAt = 0;

const SEARCH_TERMS = {
  moving: 'mover|moving|packers|relocation|logistics',
  pg: 'pg|paying guest|hostel|coliving|co-living',
  hostel: 'hostel|pg|paying guest|coliving|co-living',
  rental_apartment: 'apartment|flat|residential|real estate|property',
  property_agent: 'real estate|property agent|broker|estate agent',
  contractor: 'contractor|painter|waterproofing|tiling|interior|carpenter|renovation',
  home_services: 'plumber|electrician|cleaning|pest control',
};

/** Discover named OSM businesses around a confirmed location. */
export async function discoverCandidates({ location, radiusMeters = 5000, serviceType = 'property_agent', limit = 12, fetchImpl = fetch, sharePending = true } = {}) {
  if (!location?.area && (location?.lat == null || location?.lng == null)) throw new Error('discovery requires a location area or coordinates');
  const center = await resolveCenter(location, fetchImpl, sharePending);
  const term = SEARCH_TERMS[serviceType] ?? SEARCH_TERMS.property_agent;
  const radius = Math.min(Math.max(Number(radiusMeters) || 5000, 250), 15000);
  const query = `[out:json][timeout:20];(nwr(around:${radius},${center.lat},${center.lng})["name"~"${term}",i];);out center tags;`;
  const response = await fetchImpl(OVERPASS_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': USER_AGENT }, body: new URLSearchParams({ data: query }).toString() });
  if (!response.ok) throw new Error(`OSM discovery unavailable (HTTP ${response.status})`);
  const payload = await response.json();
  const candidates = (payload.elements ?? []).map((item) => normalizeElement(item, center, serviceType)).filter(Boolean).sort((a, b) => a.distance_km - b.distance_km).slice(0, Math.min(Math.max(Number(limit) || 12, 1), 25));
  return { available: true, provider: 'openstreetmap', attribution: '© OpenStreetMap contributors', center, candidates };
}

async function resolveCenter(location, fetchImpl, sharePending) {
  if (Number.isFinite(location?.lat) && Number.isFinite(location?.lng)) return { lat: Number(location.lat), lng: Number(location.lng), label: location.area ?? 'selected area' };
  const query = [location.area, location.city, location.pincode].filter(Boolean).join(', ');
  if (!geocodeCaches.has(fetchImpl)) geocodeCaches.set(fetchImpl, new Map());
  const cache = geocodeCaches.get(fetchImpl);
  const cached = cache.get(query);
  if (cached?.center) return { ...cached.center };
  // Keep cold callers on their original schedule, then recheck for work started during the wait.
  const waitMs = GEOCODE_INTERVAL_MS - (Date.now() - lastGeocodeAt);
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
  const current = sharePending && cache.get(query);
  if (current?.center) return { ...current.center };
  // A stuck request may be replaced after one interval, without cancelling a slow original.
  if (current?.pending && Date.now() - current.started < GEOCODE_INTERVAL_MS) {
    let timer;
    try {
      const timeout = new Promise((resolve) => { timer = setTimeout(resolve, MAX_SHARED_WAIT_MS); });
      const center = await Promise.race([current.pending, timeout]);
      // Give a follower its own attempt if its provider stopped responding.
      return center ? { ...center } : resolveCenter(location, fetchImpl, false);
    } finally {
      clearTimeout(timer);
    }
  }

  lastGeocodeAt = Date.now();
  const pending = geocode(query, fetchImpl);
  const lookup = { started: lastGeocodeAt, pending: sharePending && pending };
  cache.set(query, lookup);
  try {
    const center = await pending;
    if (cache.get(query) === lookup) cache.set(query, { center });
    return { ...center };
  } catch (error) {
    if (cache.get(query) === lookup) cache.delete(query);
    throw error;
  }
}

async function geocode(query, fetchImpl) {
  const url = new URL(NOMINATIM_URL);
  url.searchParams.set('q', query); url.searchParams.set('format', 'jsonv2'); url.searchParams.set('limit', '1');
  const response = await fetchImpl(url, { headers: { accept: 'application/json', 'user-agent': USER_AGENT } });
  if (!response.ok) throw new Error(`OSM geocoding unavailable (HTTP ${response.status})`);
  const [match] = await response.json();
  if (!match) throw new Error(`No OSM location found for ${query}`);
  if (match.display_name != null && typeof match.display_name !== 'string') throw new Error('Invalid OSM geocoding label');
  const lat = coordinate(match.lat, 90);
  const lng = coordinate(match.lon, 180);
  return { lat, lng, label: match.display_name };
}

function coordinate(value, limit) {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (!Number.isFinite(number) || Math.abs(number) > limit) throw new Error('Invalid OSM geocoding coordinates');
  return number;
}

function normalizeElement(element, center, serviceType) {
  const tags = element.tags ?? {}; const lat = Number(element.lat ?? element.center?.lat); const lng = Number(element.lon ?? element.center?.lon);
  if (!tags.name || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const distance_km = Number(haversineKm(center.lat, center.lng, lat, lng).toFixed(2));
  const phone = tags['contact:phone'] ?? tags.phone ?? '';
  return { listing_id: `osm_${element.type}_${element.id}`, listing_name: tags.name, source: 'openstreetmap', service_type: serviceType, phone, callable: Boolean(phone), area: tags['addr:suburb'] ?? tags['addr:city'] ?? center.label, lat, lng, distance_km, commute_minutes: Math.max(1, Math.round((distance_km / 25) * 60)), listing_url: `https://www.openstreetmap.org/${element.type}/${element.id}` };
}
function haversineKm(lat1, lng1, lat2, lng2) { const r = (v) => (v * Math.PI) / 180; const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2; return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)); }
