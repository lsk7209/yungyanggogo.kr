import type { NationalNutritionDatasetSlug } from "./national-nutrition-api";
import type { ComparisonBasis } from "./nutrition-comparison";

export type ComparisonItemRef = {
  dataset: NationalNutritionDatasetSlug;
  foodCode: string;
  value: string;
};

const DATASETS = new Set<NationalNutritionDatasetSlug>(["all", "food", "process", "material", "health"]);
const BASES = new Set<ComparisonBasis>(["reported", "per100g", "per100ml", "per100kcal", "perIntake"]);

export function parseComparisonSelection(values: string[], maximum = 3) {
  const seen = new Set<string>();
  const refs: ComparisonItemRef[] = [];
  let invalidCount = 0;
  let duplicateCount = 0;

  for (const rawValue of values) {
    const separator = rawValue.indexOf("|");
    if (separator <= 0) {
      invalidCount += 1;
      continue;
    }
    const dataset = rawValue.slice(0, separator).trim() as NationalNutritionDatasetSlug;
    const foodCode = rawValue.slice(separator + 1).trim().slice(0, 160);
    if (!DATASETS.has(dataset) || !foodCode || /[\u0000-\u001f\u007f]/.test(foodCode)) {
      invalidCount += 1;
      continue;
    }
    const value = `${dataset}|${foodCode}`;
    if (seen.has(value)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(value);
    refs.push({ dataset, foodCode, value });
  }

  return {
    refs,
    selectedRefs: refs.slice(0, maximum),
    tooMany: refs.length > maximum,
    invalidCount,
    duplicateCount,
  };
}

export function parseComparisonBasis(value: string | undefined): ComparisonBasis {
  return BASES.has(value as ComparisonBasis) ? (value as ComparisonBasis) : "reported";
}

export function toggleComparisonSelection(values: string[], value: string, checked: boolean) {
  // An over-limit URL shows only the first three. Do not resurrect its hidden
  // fourth value when the user removes one of the displayed selections.
  const current = parseComparisonSelection(values).selectedRefs.map((ref) => ref.value).filter((item) => item !== value);
  if (checked) current.push(value);
  return parseComparisonSelection(current).selectedRefs;
}

const DEFAULT_COMPARISON_AMOUNT = "120g";
type AmountParam = string | string[];

export type ComparisonAmountUnit = "g" | "ml";

function parseAmountParts(value: AmountParam | undefined, unit: AmountParam | undefined): string | undefined {
  if (typeof value !== "string" || typeof unit !== "string") return undefined;
  const decimal = value.trim();
  const normalizedUnit = unit.trim().toLowerCase();
  if (decimal.length > 24 || !/^\d+(?:\.\d+)?$/.test(decimal) || (normalizedUnit !== "g" && normalizedUnit !== "ml")) {
    return undefined;
  }
  const [integer, fraction = ""] = decimal.split(".");
  const whole = integer.replace(/^0+(?=\d)/, "");
  const decimals = fraction.replace(/0+$/, "");
  // The upper bound is inclusive; a fractional amount past it is invalid
  // even when a floating-point conversion would round it to the limit.
  const wholeNumber = Number(whole);
  if (wholeNumber > 100_000 || (wholeNumber === 100_000 && decimals) || (wholeNumber === 0 && !decimals)) return undefined;
  return whole + (decimals ? "." + decimals : "") + normalizedUnit;
}

function parseSerializedAmount(amount: AmountParam | undefined): string | undefined {
  if (typeof amount !== "string") return undefined;
  const match = amount.trim().match(/^(\d+(?:\.\d+)?)[ \t]*(g|ml)$/i);
  return match ? parseAmountParts(match[1], match[2]) : undefined;
}

export function normalizeComparisonAmount(value: AmountParam | undefined) {
  return parseSerializedAmount(value) ?? DEFAULT_COMPARISON_AMOUNT;
}

// Split a legacy "120g" / "300ml" amount into number + unit for the form.
export function splitComparisonAmount(amount: string): { value: string; unit: ComparisonAmountUnit } {
  const normalized = normalizeComparisonAmount(amount);
  const unit = normalized.endsWith("ml") ? "ml" : "g";
  return { value: normalized.slice(0, -unit.length), unit };
}

// Validate shared URLs and form values through the same parser. A form sends
// its last valid amount separately so an invalid edit does not reset the comparison.
export function resolveComparisonAmount({
  amount,
  amountValue,
  amountUnit,
}: {
  amount?: AmountParam;
  amountValue?: AmountParam;
  amountUnit?: AmountParam;
}): { targetServingUnit: string; invalidInput: boolean } {
  const previousAmount = parseSerializedAmount(amount);
  const targetServingUnit = previousAmount ?? DEFAULT_COMPARISON_AMOUNT;
  if (Array.isArray(amount) || Array.isArray(amountValue) || Array.isArray(amountUnit)) {
    return { targetServingUnit, invalidInput: true };
  }
  if (amountValue === undefined && amountUnit === undefined) {
    return { targetServingUnit, invalidInput: amount !== undefined && !previousAmount };
  }
  const nextAmount = parseAmountParts(amountValue, amountUnit);
  return nextAmount
    ? { targetServingUnit: nextAmount, invalidInput: false }
    : { targetServingUnit, invalidInput: true };
}

export function buildComparisonItemValue(
  dataset: NationalNutritionDatasetSlug,
  foodCode: string,
) {
  return `${dataset}|${foodCode.trim()}`;
}

export function buildComparisonCollectionHref(
  dataset: NationalNutritionDatasetSlug,
  refs: ComparisonItemRef[],
  options?: { basis: ComparisonBasis; targetServingUnit: string },
) {
  if (options) return withComparisonState(`/nutrition-data/${dataset}`, { refs, ...options });
  const params = new URLSearchParams();
  refs.forEach((ref) => params.append("item", ref.value));
  const query = params.toString();
  return `/nutrition-data/${dataset}${query ? `?${query}` : ""}`;
}

export function withComparisonState(href: string, {
  refs, basis, targetServingUnit,
}: { refs: ComparisonItemRef[]; basis: ComparisonBasis; targetServingUnit: string }) {
  const url = new URL(href, "https://local.invalid");
  url.searchParams.delete("item");
  parseComparisonSelection(refs.map((ref) => ref.value)).selectedRefs.forEach((ref) => url.searchParams.append("item", ref.value));
  url.searchParams.set("basis", parseComparisonBasis(basis));
  url.searchParams.set("amount", normalizeComparisonAmount(targetServingUnit));
  return `${url.pathname}?${url.searchParams}${url.hash}`;
}

export function buildComparisonHref({
  refs,
  basis,
  targetServingUnit,
  removeValue,
}: {
  refs: ComparisonItemRef[];
  basis: ComparisonBasis;
  targetServingUnit: string;
  removeValue?: string;
}) {
  const params = new URLSearchParams({ basis, amount: normalizeComparisonAmount(targetServingUnit) });
  refs
    .filter((ref) => ref.value !== removeValue)
    .forEach((ref) => params.append("item", ref.value));
  return `/compare?${params.toString()}`;
}


export type ComparisonState = { refs: ComparisonItemRef[]; basis: ComparisonBasis; targetServingUnit: string };

// Server-side reader for the shared comparison state in page searchParams.
export function readComparisonState(params: {
  item?: string | string[];
  basis?: string;
  amount?: AmountParam;
  amountValue?: AmountParam;
  amountUnit?: AmountParam;
} | undefined) {
  const requested = Array.isArray(params?.item) ? params.item : params?.item ? [params.item] : [];
  const selection = parseComparisonSelection(requested);
  const amount = resolveComparisonAmount({ amount: params?.amount, amountValue: params?.amountValue, amountUnit: params?.amountUnit });
  return {
    selection,
    invalidAmountInput: amount.invalidInput,
    state: {
      refs: selection.selectedRefs,
      basis: parseComparisonBasis(params?.basis),
      targetServingUnit: amount.targetServingUnit,
    } satisfies ComparisonState,
  };
}

// Carry comparison state only while something is selected, so plain browsing
// URLs stay clean and canonical-friendly.
export function withOptionalComparisonState(href: string, state: ComparisonState) {
  return state.refs.length > 0 ? withComparisonState(href, state) : href;
}

// Explicit source scope parameter: only the allow-listed "upstream" is kept.
export function parseSearchSource(value: string | undefined): "stored" | "upstream" {
  return value === "upstream" ? "upstream" : "stored";
}

export function buildDatasetSearchHref(
  dataset: NationalNutritionDatasetSlug,
  { query, source, page }: { query?: string; source?: "stored" | "upstream"; page?: number },
) {
  const params = new URLSearchParams();
  if (page && page > 1) params.set("page", String(page));
  if (query) params.set("q", query);
  if (source === "upstream") params.set("source", "upstream");
  const search = params.toString();
  return `/nutrition-data/${dataset}${search ? `?${search}` : ""}`;
}

export const DEFAULT_CARRY_KEYS = ["q", "page", "source"] as const;

type ParamReader = { get(name: string): string | null; getAll(name: string): string[]; has(name: string): boolean };

// Href for a link rendered on a page whose URL holds the comparison state.
// addItem: add one item to the current selection (full => already at the limit).
// Otherwise navigate to `href`, carrying selection/basis/amount plus only the
// `carryKeys` search params the destination also reads.
export function resolveStatefulHref(
  { href, addItem, carryKeys = DEFAULT_CARRY_KEYS }: { href: string; addItem?: string; carryKeys?: readonly string[] },
  params: ParamReader,
): { kind: "link"; href: string } | { kind: "full"; manageHref: string } {
  const refs = parseComparisonSelection(params.getAll("item")).selectedRefs;
  const basis = parseComparisonBasis(params.get("basis") ?? undefined);
  const targetServingUnit = normalizeComparisonAmount(params.get("amount") ?? undefined);
  if (addItem) {
    const next = parseComparisonSelection([...refs.map((ref) => ref.value), addItem]);
    if (next.tooMany) return { kind: "full", manageHref: buildComparisonHref({ refs, basis, targetServingUnit }) };
    return { kind: "link", href: buildComparisonHref({ refs: next.selectedRefs, basis, targetServingUnit }) };
  }
  const target = new URL(href, "https://local.invalid");
  for (const key of carryKeys) {
    const value = params.get(key);
    if (value) target.searchParams.set(key, value);
  }
  const plainHref = `${target.pathname}${target.search}`;
  // Plain browsing keeps clean URLs; carry state once something is selected or
  // a basis/amount was chosen explicitly.
  const hasState = refs.length > 0 || params.has("basis") || params.has("amount");
  return { kind: "link", href: hasState ? withComparisonState(plainHref, { refs, basis, targetServingUnit }) : plainHref };
}
