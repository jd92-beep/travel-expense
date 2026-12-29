type Trip = { currencies?: readonly string[]; intelligence?: { primaryCurrency?: string; source?: string } };

function code(value?: string) {
  const normalized = String(value || '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(normalized) ? normalized : '';
}

// HKD is both a possible trip currency and the historic home/FX anchor. The
// first foreign code is primary on legacy multi-currency trips. Never inherit
// the previous trip's currency when this trip explicitly uses HKD only.
export function currencyOfTrip(trip: Trip | undefined, fallback = 'JPY'): string {
  const codes = Array.isArray(trip?.currencies) ? trip.currencies.map(code).filter(Boolean) : [];
  const selected = code(trip?.intelligence?.primaryCurrency);
  if (selected && trip?.intelligence?.source === 'manual' && codes.includes(selected)) return selected;
  return codes.find(c => c !== 'HKD') || codes[0] || selected || code(fallback) || 'JPY';
}

// An open trip form must not overwrite a newer cloud edit or a changed role.
// Legacy rows can change a budget without a version bump.
export function tripEditKey(trip: Trip & {
  id: string; version?: number; updatedAt?: number; budget?: number; sharing?: { role?: string };
  name?: string; destinationSummary?: string; startDate?: string; endDate?: string;
  archived?: boolean; supabaseId?: string; itineraryVersion?: number;
}) {
  return JSON.stringify([
    trip.id, trip.version, trip.updatedAt, trip.budget, currencyOfTrip(trip), trip.sharing?.role,
    trip.name, trip.destinationSummary, trip.startDate, trip.endDate, !!trip.archived, trip.supabaseId, trip.itineraryVersion,
  ]);
}
