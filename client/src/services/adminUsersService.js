import { AuthenticatedRequestError, authenticatedRequest } from "./authenticatedRequest.js";

const USERS_URL = "http://localhost:5000/api/admin/users";
const OPTION_KEYS = new Set(["capability", "signal", "page", "limit", "search", "role", "sortBy", "sortOrder"]);
const ROLES = new Set(["user", "admin"]);
const SORT_FIELDS = new Set(["createdAt", "name", "email", "role"]);
const SORT_ORDERS = new Set(["asc", "desc"]);
const USER_FIELDS = ["id", "name", "email", "role", "createdAt"];

function hasFields(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isUtcTimestamp(value) {
  if (typeof value !== "string") return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function isUserRow(row) {
  return hasFields(row, USER_FIELDS) &&
    (row.id === null || (typeof row.id === "string" && /^[0-9a-f]{24}$/.test(row.id))) &&
    (row.name === null || (typeof row.name === "string" && row.name.trim() !== "")) &&
    (row.email === null || (typeof row.email === "string" && /^[^\s@]+@[^\s@]+$/.test(row.email))) &&
    (row.role === null || ROLES.has(row.role)) &&
    (row.createdAt === null || isUtcTimestamp(row.createdAt));
}

function isListing(data, page, limit) {
  if (!hasFields(data, ["users", "pagination"])) return false;
  const { users, pagination } = data;
  // The count and page are separate reads and may see different records during writes.
  return hasFields(pagination, ["page", "limit", "totalRecords", "totalPages"]) &&
    pagination.page === page && pagination.limit === limit &&
    Number.isSafeInteger(pagination.totalRecords) && pagination.totalRecords >= 0 &&
    pagination.totalPages === Math.ceil(pagination.totalRecords / limit) &&
    Array.isArray(users) && users.length <= limit && users.every(isUserRow);
}

/** Pass the administrator capability from ProtectedAdminBoundary or its outlet context. */
export async function getAdminUsers(options) {
  if (options == null) options = {};
  if (typeof options !== "object" || Array.isArray(options) ||
      Reflect.ownKeys(options).some((key) => !OPTION_KEYS.has(key))) {
    throw new AuthenticatedRequestError("invalid-request-options");
  }

  const { capability, signal, page, limit, search, role, sortBy, sortOrder } = { ...options };
  const requestedPage = page === undefined ? 1 : page;
  const requestedLimit = limit === undefined ? 25 : limit;
  if (
    !Number.isSafeInteger(requestedPage) || requestedPage < 1 ||
    !Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100 ||
    requestedPage - 1 > Math.floor(10_000 / requestedLimit) ||
    (search !== undefined && (typeof search !== "string" || [...search].length > 100 || search.includes("\0"))) ||
    (role !== undefined && !ROLES.has(role)) ||
    (sortBy !== undefined && !SORT_FIELDS.has(sortBy)) ||
    (sortOrder !== undefined && !SORT_ORDERS.has(sortOrder))
  ) {
    throw new AuthenticatedRequestError("invalid-request-options");
  }

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ page, limit, search: search?.trim() || undefined, role, sortBy, sortOrder })) {
    if (value !== undefined) params.set(key, value);
  }
  const query = params.toString();
  const url = query ? `${USERS_URL}?${query}` : USERS_URL;
  const { data, status } = await authenticatedRequest(capability, url, { method: "GET", signal });

  if (status !== 200 || !hasFields(data, ["success", "data"]) ||
      data.success !== true || !isListing(data.data, requestedPage, requestedLimit)) {
    throw new AuthenticatedRequestError("malformed-response", status);
  }
  return data.data;
}
