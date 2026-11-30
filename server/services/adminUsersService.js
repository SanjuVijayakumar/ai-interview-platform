import mongoose from "mongoose";
import User from "../models/User.js";
import { ACCOUNT_STATE_PROJECTION, accountStatusFilter, serializeAccountState } from "../utils/adminAccountState.js";

const QUERY_KEYS = new Set(["page", "limit", "search", "role", "accountStatus", "sortBy", "sortOrder"]);
const ROLES = new Set(["user", "admin"]);
const SORT_FIELDS = new Set(["createdAt", "name", "email", "role"]);
const QUERY_OPTIONS = { collation: { locale: "simple" }, maxTimeMS: 3_000 };
const USER_FIELDS = { _id: 1, name: 1, email: 1, role: 1, createdAt: 1, ...ACCOUNT_STATE_PROJECTION };

function parsePositiveInteger(value) {
  if (!/^[0-9]+$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

export function parseAdminUsersQuery(rawQuery) {
  // Read the wire keys before any Express query parser can collapse duplicates or brackets.
  const params = new Map();
  for (const [key, value] of new URLSearchParams(`?${rawQuery}`)) {
    if (!QUERY_KEYS.has(key) || params.has(key)) return null;
    params.set(key, value);
  }

  const page = parsePositiveInteger(params.get("page") ?? "1");
  const limit = parsePositiveInteger(params.get("limit") ?? "25");
  if (page === null || limit === null || limit > 100 || page - 1 > Math.floor(10_000 / limit)) {
    return null;
  }

  const search = params.get("search") ?? "";
  const role = params.get("role");
  const accountStatus = params.get("accountStatus");
  const sortBy = params.get("sortBy") ?? "createdAt";
  const sortOrder = params.get("sortOrder") ?? "desc";
  if (
    [...search].length > 100 || search.includes("\0") ||
    (role !== undefined && !ROLES.has(role)) ||
    (accountStatus !== undefined && !["active", "suspended"].includes(accountStatus)) ||
    !SORT_FIELDS.has(sortBy) ||
    (sortOrder !== "asc" && sortOrder !== "desc")
  ) return null;

  return { page, limit, search: search.trim(), role, ...(accountStatus === undefined ? {} : { accountStatus }), sortBy, sortOrder };
}

function serializeUser(user) {
  return {
    id: user._id instanceof mongoose.Types.ObjectId ? user._id.toHexString() : null,
    name: typeof user.name === "string" && user.name.trim() ? user.name : null,
    email: typeof user.email === "string" && /^[^\s@]+@[^\s@]+$/.test(user.email) ? user.email : null,
    role: ROLES.has(user.role) ? user.role : null,
    accountStatus: serializeAccountState(user).accountStatus,
    createdAt: user.createdAt instanceof Date && Number.isFinite(user.createdAt.getTime())
      ? user.createdAt.toISOString()
      : null,
  };
}

export async function getAdminUsers({ page, limit, search, role, accountStatus, sortBy, sortOrder }, model = User) {
  const filter = {};
  if (role) filter.role = role;
  if (accountStatus) filter.$expr = accountStatusFilter(accountStatus);
  if (search) {
    const literal = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(literal, "i");
    filter.$or = [{ name: pattern }, { email: pattern }];
  }
  const direction = sortOrder === "asc" ? 1 : -1;
  const [totalRecords, rows] = await Promise.all([
    model.countDocuments(filter, QUERY_OPTIONS).exec(),
    model.find(filter, USER_FIELDS, { ...QUERY_OPTIONS, promoteValues: false })
      .sort({ [sortBy]: direction, _id: direction })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean()
      .exec(),
  ]);

  return {
    users: rows.map(serializeUser),
    pagination: { page, limit, totalRecords, totalPages: Math.ceil(totalRecords / limit) },
  };
}
