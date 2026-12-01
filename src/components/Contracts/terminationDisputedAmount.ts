export function parseDisputedAmount(value: string): number | undefined {
  const text = value.trim().replace(',', '.');
  if (!text) return undefined;
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return Number.NaN;
  const amount = Number(text);
  return amount <= 999999999999.99 ? amount : Number.NaN;
}
