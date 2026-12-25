import {
  CITY_FALLBACK_COORDINATES,
  DEFAULT_DELIVERY_SPEED_KMH,
  MIN_TRAVEL_MINUTES,
  type City,
} from '@twiggy/shared';

const EARTH_RADIUS_KM = 6371;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function isValidLatLng(
  lat: number | null | undefined,
  lng: number | null | undefined,
): lat is number {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Computes straight-line distance in kilometers between two GPS coordinates using Haversine.
 */
export function calculateHaversineKm(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
): number {
  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const a =
    sinLat * sinLat + Math.cos(toRadians(from.lat)) * Math.cos(toRadians(to.lat)) * sinLng * sinLng;
  const clampedA = Math.min(1, Math.max(0, a));
  const c = 2 * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA));
  return Math.round(EARTH_RADIUS_KM * c * 100) / 100;
}

export interface EtaResult {
  distanceKm: number | null;
  travelMinutes: number | null;
  etaMinutes: number | null;
  source: 'user_coordinates' | 'city_fallback' | 'unavailable';
}

/**
 * Estimates delivery ETA = prep_minutes + travel time (Haversine at configurable speed).
 * Falls back to documented city-center coordinates when user coordinates are unavailable.
 * Returns clearly marked estimates (never NaN or negative values).
 */
export function estimateDeliveryEta(options: {
  restaurantLat: number;
  restaurantLng: number;
  restaurantCity: City;
  prepMinutes: number;
  userLat?: number | null;
  userLng?: number | null;
  speedKmh?: number;
}): EtaResult {
  const { restaurantLat, restaurantLng, restaurantCity, prepMinutes, userLat, userLng } = options;
  const speedKmh =
    options.speedKmh && options.speedKmh > 0 ? options.speedKmh : DEFAULT_DELIVERY_SPEED_KMH;

  if (
    !Number.isFinite(prepMinutes) ||
    prepMinutes <= 0 ||
    !isValidLatLng(restaurantLat, restaurantLng)
  ) {
    return { distanceKm: null, travelMinutes: null, etaMinutes: null, source: 'unavailable' };
  }

  let destination: { lat: number; lng: number };
  let source: EtaResult['source'];

  if (isValidLatLng(userLat, userLng)) {
    destination = { lat: userLat, lng: userLng as number };
    source = 'user_coordinates';
  } else {
    destination = CITY_FALLBACK_COORDINATES[restaurantCity];
    source = 'city_fallback';
  }

  const distanceKm = calculateHaversineKm({ lat: restaurantLat, lng: restaurantLng }, destination);
  const rawTravelMinutes = (distanceKm / speedKmh) * 60;
  const travelMinutes = Math.max(MIN_TRAVEL_MINUTES, Math.ceil(rawTravelMinutes));
  const etaMinutes = Math.max(1, Math.ceil(prepMinutes) + travelMinutes);

  return {
    distanceKm,
    travelMinutes,
    etaMinutes,
    source,
  };
}
