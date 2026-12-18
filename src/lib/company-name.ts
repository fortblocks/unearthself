/**
 * Conversational company names a letter may use in place of the raw card org.
 * The exact org is always accepted. Short forms are produced only by stripping
 * a subsidiary clause, a legal-entity suffix, or a trailing Group when a brand remains.
 * An unrelated name is never added. One letter has to use one of these forms in every {company} slot.
 */

const LEGAL_SUFFIXES = [
  "Incorporated",
  "Corporation",
  "Limited",
  "L.L.C.",
  "L.L.P.",
  "P.L.C.",
  "L.P.",
  "LLC",
  "LLP",
  "ULC",
  "GmbH",
  "PLC",
  "Corp.",
  "Corp",
  "Inc.",
  "Inc",
  "Ltd.",
  "Ltd",
  "Co.",
  "Co",
  "LP",
] as const;

const LEGAL_SUFFIXES_LONGEST_FIRST = [...LEGAL_SUFFIXES].sort((left, right) => right.length - left.length);

/** ", an SEB Company", ", a … Company", ", a division of …", ", part of …". */
const APPOSITIVE_PATTERNS = [
  /^(.+?),\s+(?:an|a)\s+\S+(?:\s+\S+)*\s+Company$/i,
  /^(.+?),\s+a\s+division\s+of\s+.+$/i,
  /^(.+?),\s+part\s+of\s+.+$/i,
];

const SUFFIX_ONLY = new Set(LEGAL_SUFFIXES.map((suffix) => suffix.toLowerCase().replace(/\./g, "")));

function clearBrand(brand: string) {
  const text = brand.trim();
  if (text.length < 2) return false;
  if (/^(?:the|a|an)$/i.test(text)) return false;
  const folded = text.toLowerCase().replace(/[.,]/g, "").trim();
  if (!folded || SUFFIX_ONLY.has(folded)) return false;
  return /[A-Za-z0-9]/.test(text);
}

function shortenOnce(name: string) {
  const next: string[] = [];
  const add = (value: string | null) => {
    const brand = (value ?? "").trim().replace(/,+$/g, "").trim();
    if (!brand || brand.length >= name.length || !clearBrand(brand) || next.includes(brand)) return;
    next.push(brand);
  };
  for (const pattern of APPOSITIVE_PATTERNS) {
    add(pattern.exec(name)?.[1] ?? null);
  }
  for (const suffix of LEGAL_SUFFIXES_LONGEST_FIRST) {
    const escaped = suffix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const optionalDot = suffix.endsWith(".") ? "" : "\\.?";
    const match = new RegExp(`^(.*\\S)(?:,)?\\s+${escaped}${optionalDot}$`, "i").exec(name);
    if (match) add(match[1] ?? null);
  }
  const group = /^(.*\S)\s+Group$/i.exec(name);
  if (group) add(group[1] ?? null);
  return next;
}

/** Exact org, then each shorter form derived from it. Longest first. Empty when the org is blank. */
export function conversationalCompanyNames(org: string) {
  const exact = org.trim();
  if (!exact) return [];
  const accepted = new Set<string>();
  const pending = [exact];
  while (pending.length > 0) {
    const current = pending.pop() ?? "";
    if (!current || accepted.has(current)) continue;
    accepted.add(current);
    for (const shorter of shortenOnce(current)) {
      if (!accepted.has(shorter)) pending.push(shorter);
    }
  }
  return [...accepted].sort((left, right) => right.length - left.length || left.localeCompare(right));
}

/** A whole-name match. "Maplesoft" matches "Maplesoft Group" and does not match "Maplesoftware". */
export function companyNameAppears(text: string, name: string) {
  const needle = name.replace(/\u2014/g, ",").replace(/\s+/g, " ").trim();
  if (needle.length < 2) return false;
  const hay = text.replace(/\u2014/g, ",").replace(/\s+/g, " ");
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^A-Za-z0-9])${escaped}(?![A-Za-z0-9])`).test(hay);
}
