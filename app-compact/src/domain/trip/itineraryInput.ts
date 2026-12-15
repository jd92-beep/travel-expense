// Import boundaries only. Never reclassify or delete a user's saved itinerary.
export function isTripDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Match high-confidence boilerplate, not arbitrary words inside a place name.
// Unfamiliar names, legitimate booking numbers and travel reminders stay available for review.
const boilerplate = /^(?:unsubscribe\b|view (?:this )?(?:email|message) in (?:a |your )?browser\b|manage (?:email )?preferences\b|sent from my (?:iphone|ipad|android)\b|follow us\b|click here\b|all rights reserved\b|advertisement\b|sponsored (?:post|content|link)\b|promo code\b|廣告(?:[：:｜|\s]|$)|取消訂閱|退訂(?:郵件|電郵|電子報|訊息|$)|點擊(?:這裡|此處|連結)|追蹤我們|立即訂閱|版權所有|優惠碼[：:]|©)/i;
const embeddedCommand = /^(?:(?:please\s+)?(?:ignore|disregard|forget)\s+(?:all\s+)?(?:the\s+)?(?:above|previous|prior|system)\s+(?:instructions?|prompts?|rules?)\b|(?:system|assistant|developer)\s*(?:prompt)?\s*[:：]|(?:請)?忽略(?:以上|之前|所有|先前|前面|上面).{0,8}(?:指令|提示|規則))/i;

function isNoise(value: string) {
  const content = value.normalize('NFKC').replace(/[\u200b\u2060\ufeff]/g, '').trim()
    .replace(/^(?:[-*•·#|>_]\s*|\d{1,3}[.)、]\s+)+/, '')
    .replace(/^\d{1,2}:\d{2}\s*(?:am|pm)?\s*(?:(?:[–—~-]|至)\s*\d{1,2}:\d{2}\s*(?:am|pm)?)?\s*[:|–—*_ -]*/i, '')
    .replace(/[\s*_|]+$/, '');
  return boilerplate.test(content) || embeddedCommand.test(content)
    || /^(?:(?:https?:\/\/|www\.)\S+|mailto:\S+|[^\s@]+@[^\s@]+\.[^\s@]+)$/i.test(content)
    || /^(?:from|to|cc|bcc|reply-to|寄件者|收件者|副本)\s*:.*[^\s@]+@[^\s@]+\.[^\s@]+/i.test(content);
}

export function isTripName(value: unknown): value is string {
  return typeof value === 'string' && /[\p{L}\p{N}]/u.test(value)
    && !/<\/?[a-z][^>]*>/i.test(value) && !isNoise(value)
    && !/^(?:n\/?a|null|undefined|unknown|tbd|spot\s*#?\d+|未命名(?:地點)?|地點名稱|待定|\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}(?:\s*[-–—]\s*\d{1,2}:\d{2})?)$/i.test(value.normalize('NFKC').trim());
}

export function cleanItinerarySource(value: string) {
  let ignored = 0;
  const text = value
    .replace(/<!--[\s\S]*?-->|<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, () => { ignored++; return '\n'; })
    // Never instantiate untrusted markup (including remote images). Keep table columns,
    // lists and paragraph boundaries, but don't forward attributes or tracking pixels.
    .replace(/<\/?(?:p|div|ul|ol|tr|table|h[1-6]|br|section|footer|header|blockquote)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ').replace(/<\/li\s*>/gi, '\n')
    .replace(/<t[dh]\b[^>]*>/gi, '| ')
    .replace(/<\/?[a-z][\w:-]*(?:\s[^>]*)?\/?>/gi, '')
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/gi, entity =>
      ({ '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }[entity.toLowerCase()] || entity))
    .replace(/[\u200b\u2060\ufeff]/g, '')
    .split(/\r\n?|\n/)
    .filter(line => {
      if (!isNoise(line)) return true;
      ignored++;
      return false;
    })
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text, ignored };
}
