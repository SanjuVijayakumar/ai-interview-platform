export const ADMIN_USERS_PATH = "/admin/users";
export const PAGE_SIZES = [10, 25, 50, 100];
export const USER_COLUMNS = [["name", "Name"], ["email", "Email"], ["role", "Role"], ["createdAt", "Registration date"]];
export const DEFAULT_USER_QUERY = { page: 1, limit: 25, search: "", role: "", accountStatus: "", sortBy: "createdAt", sortOrder: "desc" };

export const maxAdminPage = (limit) => Math.floor(10_000 / limit) + 1;
export const isAdminUserId = (id) => typeof id === "string" && id.length === 24 && !/[^0-9a-f]/i.test(id);

export function validateUsersReturnState(state, listingScope) {
  if (!listingScope || state?.listingScope !== listingScope || !state.userQuery) return null;
  const { search, role, accountStatus = "", sortBy, sortOrder, page, limit } = state.userQuery;
  if (typeof search !== "string" || search !== search.trim() || [...search].length > 100 || search.includes("\0") ||
      !["", "user", "admin"].includes(role) || !["", "active", "suspended"].includes(accountStatus) ||
      !USER_COLUMNS.some(([field]) => field === sortBy) ||
      !["asc", "desc"].includes(sortOrder) || !PAGE_SIZES.includes(limit) ||
      !Number.isSafeInteger(page) || page < 1 || page > maxAdminPage(limit)) {
    return null;
  }
  return { listingScope, userQuery: { search, role, accountStatus, sortBy, sortOrder, page, limit } };
}
