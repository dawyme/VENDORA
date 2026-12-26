const ALLOWED_DAYS = new Set(['7', '30', '90']);

/** Return a bounded, real-time analytics window for a validated range. */
export function analyticsWindow(range: string, now = Date.now()): { from: string; to: string } {
  if (!ALLOWED_DAYS.has(range)) throw new Error('Unsupported analytics range');
  const end = new Date(now);
  const start = new Date(now - Number(range) * 86_400_000);
  if (Number.isNaN(end.getTime()) || Number.isNaN(start.getTime())) throw new Error('Invalid analytics window');
  return { from: start.toISOString(), to: end.toISOString() };
}
