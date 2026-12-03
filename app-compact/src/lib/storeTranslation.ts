import { callPreferredJson, coerceModelJson } from './ai';
import type { AppState } from './types';

// Broad "this name needs translating" detector — covers scripts across Asia, the Middle East,
// the Indian subcontinent and Europe so the Stats Top-10 translator works worldwide, not just JP/KR.
// Ranges (in order below):
//   - Hiragana (぀-ゟ), Katakana incl. phonetic extensions (゠-ヿ, ㇰ-ㇿ)
//   - Hangul syllables (가-힣)
//   - Arabic (؀-ۿ) + Arabic Supplement (ݐ-ݿ)
//   - Hebrew (֐-׿)
//   - Devanagari (ऀ-ॿ), Bengali (ঀ-৿), Gurmukhi (਀-੿), Gujarati (઀-૿),
//     Tamil (஀-௿), Telugu (ఀ-౿), Kannada (ಀ-೿), Malayalam (ഀ-ൿ)
//   - Thai (฀-๿), Lao (຀-໿), Khmer (ក-៿), Myanmar (က-႟)
//   - Cyrillic (Ѐ-ӿ), Greek (Ͱ-Ͽ)
//   - Latin-1 Supplement letters (À-ÖØ-öø-ÿ — excludes × U+00D7 and ÷ U+00F7, which aren't
//     letters), Latin Extended-A (Ā-ſ) and Extended-B (ƀ-ɏ) — catches accented/diacritic Latin
//     names (French/German/Czech/Turkish/Nordic etc: é ü ø ß ç ř ğ å …).
// Deliberately NOT matched: Han-only (Chinese-readable) and plain-ASCII Latin strings. Pure-ASCII
// names are indistinguishable from English brand names (e.g. "Migros") and are conventionally
// left as-is rather than "translated" into themselves.
const FOREIGN_SCRIPT_RE =
  /[぀-ゟ゠-ヿㇰ-ㇿ가-힣؀-ۿݐ-ݿ֐-׿ऀ-ॿঀ-৿਀-੿઀-૿஀-௿ఀ-౿ಀ-೿ഀ-ൿ฀-๿຀-໿ក-៿က-႟Ѐ-ӿͰ-ϿÀ-ÖØ-öø-ÿĀ-ſƀ-ɏ]/;
const HAN_RE = /[一-鿿]/;

/** True iff `name` contains a non-Han, non-ASCII script (JP/KR/Arabic/Hebrew/Indic/SEA/Cyrillic/Greek/accented Latin/…) — i.e. needs a Cantonese/Chinese translation. */
export function needsTranslation(name: string): boolean {
  return FOREIGN_SCRIPT_RE.test(String(name || ''));
}

/**
 * AI scan/voice prompts sometimes already inline a translation as "原文 (譯文)" / "原文（譯文）"
 * in the store string. If the trailing parenthesized segment is Han text that differs from the
 * original, split it out instead of asking the AI again.
 */
export function splitInlineTranslation(store: string): { original: string; translated: string } | null {
  const raw = String(store || '').trim();
  if (!raw) return null;
  const match = raw.match(/^(.*?)\s*[(（]([^()（）]+)[)）]\s*$/);
  if (!match) return null;
  const original = match[1].trim();
  const translated = match[2].trim();
  if (!original || !translated) return null;
  if (!HAN_RE.test(translated)) return null;
  if (translated === original) return null;
  return { original, translated };
}

/**
 * One batched AI call translating a list of foreign-language shop names into their official
 * Chinese/English name (or a natural Cantonese translation as last resort). Never throws —
 * any failure resolves to `{}` so callers can silently fall back to showing originals only.
 */
export async function translateStoreNames(state: AppState, names: string[]): Promise<Record<string, string>> {
  const uniqueNames = Array.from(new Set(names.map((n) => String(n || '').trim()).filter(Boolean)));
  if (!uniqueNames.length) return {};

  try {
    const raw = await callPreferredJson(state, { task: 'merchants', names: uniqueNames.slice(0, 100) }, 'trip');
    const parsed = coerceModelJson(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, string> = {};
    for (const name of uniqueNames) {
      const value = (parsed as Record<string, unknown>)[name];
      if (typeof value !== 'string') continue;
      const trimmed = value.trim();
      if (!trimmed || trimmed === name) continue;
      result[name] = trimmed;
    }
    return result;
  } catch {
    return {};
  }
}
