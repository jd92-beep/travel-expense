// Runtime contract for plain Node, Worker and both browser clients.
// Shared by normal extraction, bulk health checks and screenshot queues.
// Read only the known error fields. Do not echo or stringify request bodies,
// credentials or arbitrary nested provider objects in diagnostics.
export function isQuotaOrRateLimitError(value, depth = 0) {
  if (value == null || depth > 5) return false;
  if (typeof value === 'object') {
    const error = value;
    if (Array.isArray(value)) return value.slice(0, 20).some(item => isQuotaOrRateLimitError(item, depth + 1));
    return ['status', 'statusCode', 'code', 'error', 'message', 'reason', 'details', 'cause']
      .some(key => isQuotaOrRateLimitError(error[key], depth + 1));
  }
  return /(?:\b429\b|quota|(?:daily|rate|day|request)[ \t._-]*limit|too[ _-]*many[ _-]*requests|resource[ _-]*exhausted|用量|配額|配额|限額|限额|額度|额度|限流)/i.test(String(value));
}

export function stopsProviderSwitch(value, depth = 0) {
  if (value == null || depth > 5) return false;
  if (Array.isArray(value)) return value.slice(0, 20).some(item => stopsProviderSwitch(item, depth + 1));
  if (typeof value === 'object') {
    const e = value;
    return ['status', 'statusCode', 'code', 'error', 'message', 'details', 'reason', 'cause']
      .some(key => stopsProviderSwitch(e[key], depth + 1));
  }
  return /(?:\b(?:400|401|402|403|404|408|413|422|429|504)\b|timed?\s*out|cancel|abort|逾時|超時|authenticat|permission|credentials?|api[ _-]?key|not allowlisted|forbidden|unauthori[sz]ed|insufficient|invalid grant|credit|billing|payment required|invalid session|safety|content[ _-]?filter|policy|拒絕|授權|登入|認證|金鑰|餘額)/i.test(String(value));
}
