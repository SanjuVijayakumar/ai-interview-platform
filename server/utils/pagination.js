const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const MAX_OFFSET = 10_000;

function positiveInteger(value) {
  if (!/^[0-9]+$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

export function parsePagination(params) {
  const page = positiveInteger(params.get("page") ?? DEFAULT_PAGE);
  const limit = positiveInteger(params.get("limit") ?? DEFAULT_LIMIT);
  if (page === null || limit === null || limit > MAX_LIMIT ||
      page - 1 > Math.floor(MAX_OFFSET / limit)) return null;
  return { page, limit };
}

export function parsePaginatedQuery(rawQuery, keys) {
  if (rawQuery.length > 4096 || (rawQuery && rawQuery.split("&").some((pair) => !pair.includes("=")))) return null;
  // URLSearchParams replaces malformed UTF-8 instead of rejecting it.
  try { decodeURIComponent(rawQuery); } catch { return null; }
  const params = new Map();
  for (const [key, value] of new URLSearchParams(`?${rawQuery}`)) {
    if (!keys.includes(key) || params.has(key) || /\p{Cc}/u.test(value)) return null;
    params.set(key, value);
  }
  const pagination = parsePagination(params);
  return pagination ? { params, pagination } : null;
}

export function pageMetadata({ page, limit }, totalRecords) {
  return { page, limit, totalRecords, totalPages: Math.ceil(totalRecords / limit) };
}
