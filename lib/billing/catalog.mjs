export const canonicalPlanCodes = Object.freeze(['starter', 'business', 'professional', 'enterprise']);

export function annualSavingsPercent(monthlyMinor, annualMinor) {
  const monthly = Number(monthlyMinor);
  const annual = Number(annualMinor);
  if (!Number.isSafeInteger(monthly) || !Number.isSafeInteger(annual) || monthly <= 0 || annual < 0) return null;
  const percentage = ((monthly * 12 - annual) / (monthly * 12)) * 100;
  return Number.isFinite(percentage) ? Math.round(percentage * 100) / 100 : null;
}

export function validatePlanPrice(plan) {
  if (!plan || typeof plan !== 'object') return false;
  const monthly = Number(plan.monthly_price_minor);
  const annual = Number(plan.annual_price_minor);
  if (!Number.isSafeInteger(monthly) || !Number.isSafeInteger(annual) || monthly < 0 || annual < 0) return false;
  if (plan.code === 'starter') return monthly === 0 && annual === 0 && plan.monthly_price_label === 'Free' && plan.annual_price_label === 'Free';
  return annual === monthly * 10;
}

export function billingPeriodLabel(period) {
  return period === 'year' ? 'year' : 'month';
}

export function formatUsdMinor(value) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < 0) return 'Price unavailable';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(amount / 100);
}
