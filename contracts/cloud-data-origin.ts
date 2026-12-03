export function cloudDataOrigin(configured: string | undefined, supabaseOrigin: string): string {
  const origin = configured?.trim().replace(/\/$/, '');
  if (!origin) return supabaseOrigin;
  if (!/^https:\/\/[a-z0-9-]+\.onrender\.com$/i.test(origin)) {
    throw new Error('Invalid Travel Expense cloud data origin');
  }
  return origin;
}
