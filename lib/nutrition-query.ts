export function normalizeNutritionSearchQuery(value: string | readonly string[] | null | undefined) {
  // Match URLSearchParams.get() for repeated q values in Next.js pages.
  const first = typeof value === "string" ? value : value?.[0];
  return (first ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 100);
}

export function parseBoundedPositiveInteger(
  value: string | null | undefined,
  fallback: number,
  maximum: number,
) {
  if (!value || !/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, maximum);
}
