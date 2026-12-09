/**
 * Build a SQL LIKE pattern that matches a document identifier (cedula, passport, etc.)
 * regardless of formatting differences (dots, dashes, spaces).
 *
 * E.g. input "1.023.456.789" -> "%1023456789%" so it matches "1023456789" or "1.023.456.789".
 * Returns null if the normalized input is empty or too short to be useful.
 */
export function buildDocumentIdentifierLikePattern(search: string): string | null {
  if (!search) return null;
  // Strip everything except letters and digits
  const normalized = search.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  // Only search if we have at least 3 characters to avoid too-broad matches
  if (normalized.length < 3) return null;
  return `%${normalized}%`;
}

const CONTRACT_ZERO_PADDING = /(^|[A-Z])0+(?=\d)/g;

/**
 * Normalize a contract reference so "MOT-893", "mot 893" and "MOT-0893" compare equal:
 * uppercase, keep only letters/digits and drop zero padding before each number.
 */
export function normalizeContractReference(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "")
    .replace(CONTRACT_ZERO_PADDING, "$1");
}

/**
 * LIKE pattern for contract references typed with a different separator or zero padding.
 * Returns null when the search has no digits (names are already covered by plain ILIKE).
 */
export function buildContractReferenceLikePattern(search: string): string | null {
  if (!/\d/.test(search)) return null;
  const normalized = normalizeContractReference(search);
  if (normalized.length < 2) return null;
  return `%${normalized}%`;
}

/** SQL expression equivalent to normalizeContractReference for a text column. */
export function contractReferenceKeySql(column: string): string {
  return `regexp_replace(regexp_replace(upper(coalesce(${column}, '')), '[^A-Z0-9]+', '', 'g'), '(^|[A-Z])0+([0-9])', '\\1\\2', 'g')`;
}
