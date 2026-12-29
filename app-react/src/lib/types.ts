import type * as Ledger from '../../../contracts/ledger-types';
export type * from '../../../contracts/ledger-types';

// This client's theme picker has fewer entries. The ledger itself is shared.
export type TripThemeKey = 'japan_washi' | 'korea_editorial' | 'taiwan_nightmarket' | 'europe_rail' | 'global_journal';
export type ThemePreference = 'auto' | TripThemeKey;
export type TripIntelligence = Ledger.TripIntelligence<TripThemeKey>;
export type TripProfile = Ledger.TripProfile<TripThemeKey>;
export type TripDraft = Ledger.TripDraft<TripThemeKey>;
export type AppState = Ledger.AppState<TripThemeKey, ThemePreference>;
