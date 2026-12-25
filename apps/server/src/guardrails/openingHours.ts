const IST_TIMEZONE = 'Asia/Kolkata';

const istFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST_TIMEZONE,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function parseHHMMToMinutes(timeStr: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(timeStr.trim());
  if (!match || !match[1] || !match[2]) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function getMinutesSinceMidnightInIST(now: Date = new Date()): number {
  const parts = istFormatter.formatToParts(now);
  const hourPart = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const minutePart = parts.find((p) => p.type === 'minute')?.value ?? '00';
  // Intl can return "24" for midnight in rare ICU implementations; normalize mod 24.
  const hour = Number(hourPart) % 24;
  const minute = Number(minutePart);
  return hour * 60 + minute;
}

export interface AvailabilityResult {
  currentlyOpen: boolean;
  reason: string;
}

/**
 * Evaluates restaurant availability using BOTH explicit is_open flag AND
 * open_hours in Asia/Kolkata timezone (correctly handling overnight windows like 18:00-02:00).
 */
export function evaluateRestaurantAvailability(
  restaurant: { is_open: boolean; open_hours: string },
  now: Date = new Date(),
): AvailabilityResult {
  if (!restaurant.is_open) {
    return {
      currentlyOpen: false,
      reason: 'Restaurant is marked closed',
    };
  }

  const [startRaw, endRaw] = restaurant.open_hours.split('-');
  if (!startRaw || !endRaw) {
    return {
      currentlyOpen: false,
      reason: 'Restaurant opening hours are invalid',
    };
  }

  const startMinutes = parseHHMMToMinutes(startRaw);
  const endMinutes = parseHHMMToMinutes(endRaw);
  if (startMinutes === null || endMinutes === null) {
    return {
      currentlyOpen: false,
      reason: 'Restaurant opening hours are invalid',
    };
  }

  const currentMinutes = getMinutesSinceMidnightInIST(now);

  // Full 24-hour window
  if (startMinutes === endMinutes) {
    return {
      currentlyOpen: true,
      reason: 'Open 24 hours',
    };
  }

  // Standard daytime window (e.g. 10:00-23:00)
  if (startMinutes < endMinutes) {
    const open = currentMinutes >= startMinutes && currentMinutes < endMinutes;
    return {
      currentlyOpen: open,
      reason: open
        ? `Open (${restaurant.open_hours} IST)`
        : `Closed outside opening hours (${restaurant.open_hours} IST)`,
    };
  }

  // Overnight window crossing midnight (e.g. 18:00-02:00)
  const open = currentMinutes >= startMinutes || currentMinutes < endMinutes;
  return {
    currentlyOpen: open,
    reason: open
      ? `Open overnight (${restaurant.open_hours} IST)`
      : `Closed outside opening hours (${restaurant.open_hours} IST)`,
  };
}
