import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useOutletContext } from "react-router-dom";
import { AdminAccountStatusBadge, AdminDate, AdminUserAvatar, AdminUserRoleBadge } from "../components/admin/AdminUserFields.jsx";
import { getAdminUsers } from "../services/adminUsersService.js";
import {
  ADMIN_USERS_PATH, DEFAULT_USER_QUERY, isAdminUserId, maxAdminPage, PAGE_SIZES, USER_COLUMNS,
  validateUsersReturnState,
} from "./adminUserNavigation.js";
const numberFormat = new Intl.NumberFormat();
const button = "theme-secondary-button theme-focus-ring min-h-11 rounded-xl border px-4 py-2 text-sm font-semibold disabled:opacity-60";
const input = "theme-input min-h-11 rounded-xl border px-3 py-2 text-sm";

function UsersTable({ query, users, loading, emptyMessage, onSort, listingScope }) {
  return (
    <div role="region" aria-label="User listing" tabIndex={0} className="theme-focus-ring overflow-x-auto">
      <table className="w-full min-w-[56rem] table-fixed text-left text-sm">
        <caption className="sr-only">Administrator user listing</caption>
        <thead className="theme-inset-surface theme-text-secondary">
          <tr>
            {USER_COLUMNS.map(([field, label]) => {
              const sorted = query.sortBy === field;
              const ascending = query.sortOrder === "asc";
              return (
                <th key={field} scope="col" aria-sort={sorted ? (ascending ? "ascending" : "descending") : undefined}
                  className={field === "email" ? "w-[28%] px-4" : "px-4"}>
                  <button type="button" onClick={() => onSort(field)}
                    className="theme-focus-ring inline-flex min-h-11 items-center gap-2 rounded-md text-left font-semibold">
                    {label}
                    <span aria-hidden="true" className={sorted ? "theme-text-accent" : "theme-text-muted"}>
                      {sorted ? (ascending ? "↑" : "↓") : "↕"}
                    </span>
                  </button>
                </th>
              );
            })}
            <th scope="col" className="px-4">Account Status</th>
            <th scope="col" className="px-4">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y theme-dividers">
          {loading && Array.from({ length: 5 }, (_, index) => (
            <tr key={index} aria-hidden="true">
              {[...USER_COLUMNS, ["accountStatus"], ["actions"]].map(([field]) => (
                <td key={field} className="px-4 py-5"><div className="theme-raised-surface h-4 w-3/4 rounded" /></td>
              ))}
            </tr>
          ))}
          {users?.map(({ id, name, email, role, accountStatus, createdAt }, index) => {
            return (
              <tr key={id ?? `legacy-${index}`} className="theme-hover-surface">
                <th scope="row" className="px-4 py-3 font-medium">
                  <div className="flex items-center gap-3">
                    <AdminUserAvatar name={name} />
                    <span className="wrap-anywhere">{name ?? "Name unavailable"}</span>
                  </div>
                </th>
                <td className="theme-text-secondary wrap-anywhere px-4 py-3">{email ?? "Email unavailable"}</td>
                <td className="px-4 py-3"><AdminUserRoleBadge role={role} /></td>
                <td className="theme-text-secondary px-4 py-3">
                  <AdminDate value={createdAt} />
                </td>
                <td className="px-4 py-3"><AdminAccountStatusBadge status={accountStatus} /></td>
                <td className="px-4 py-3">
                  {isAdminUserId(id) && (
                    <Link to={`${ADMIN_USERS_PATH}/${id}`} state={{ listingScope, userQuery: query }}
                      aria-label={name ? `View Details for ${name}` : undefined}
                      className="theme-text-accent theme-focus-ring inline-flex min-h-11 items-center rounded-md font-semibold underline">
                      View Details
                    </Link>
                  )}
                </td>
              </tr>
            );
          })}
          {emptyMessage && (
            <tr><td colSpan={6} className="theme-text-secondary px-4 py-10 text-center">{emptyMessage}</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function AdminUsers({ capability, listingScope, initialQuery }) {
  const [query, setQuery] = useState(initialQuery);
  const [draft, setDraft] = useState(initialQuery.search);
  const [result, setResult] = useState(null);
  const pending = useRef(null);
  const search = draft.trim();
  const debouncing = search !== query.search;

  useEffect(() => {
    if (!debouncing) return;
    const timer = setTimeout(() => {
      setQuery((previous) => ({ ...previous, search, page: 1 }));
    }, 400);
    return () => clearTimeout(timer);
  }, [debouncing, search, draft]);

  const load = useCallback(async () => {
    if (debouncing || pending.current || !capability.isCurrent()) return;
    const controller = new AbortController();
    pending.current = controller;
    const isCurrent = () => pending.current === controller && !controller.signal.aborted && capability.isCurrent();

    setResult((previous) => ({
      capability, query, loading: true, error: false,
      data: previous?.query === query && previous.capability === capability ? previous.data : null,
    }));
    try {
      const data = await getAdminUsers({ ...query, role: query.role || undefined,
        accountStatus: query.accountStatus || undefined, capability, signal: controller.signal });
      if (isCurrent()) setResult({ capability, query, data, loading: false, error: false });
    } catch {
      if (isCurrent()) setResult((previous) => ({ ...previous, loading: false, error: true }));
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }, [capability, debouncing, query]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => { if (active) void load(); });
    return () => {
      active = false;
      const controller = pending.current;
      pending.current = null;
      controller?.abort();
    };
  }, [load]);

  const current = !debouncing && result?.query === query && result.capability === capability && capability.isCurrent()
    ? result : null;
  const { data, error, loading } = current ?? { loading: true };
  const { totalRecords, totalPages } = data?.pagination ?? {};
  const maxPage = maxAdminPage(query.limit);
  const outOfRange = data?.users.length === 0 && query.page > Math.max(totalPages, 1);
  const emptyMessage = data?.users.length === 0 && (outOfRange ? "No users on this page."
    : query.search || query.role || query.accountStatus ? "No users match your filters."
      : totalRecords === 0 ? "No user accounts have been registered." : "No users on this page.");

  function updateQuery(changes) {
    setQuery((previous) => ({ ...previous, ...changes, page: 1 }));
  }

  function sortBy(field) {
    updateQuery({ sortBy: field, sortOrder: query.sortBy === field && query.sortOrder === "asc" ? "desc" : "asc" });
  }

  function clearFilters() {
    setDraft("");
    updateQuery({ search: "", role: "", accountStatus: "" });
  }

  function goToPage(page) {
    setQuery((previous) => ({ ...previous, page }));
  }

  return (
    <section aria-labelledby="admin-users-title" className="min-w-0 space-y-6 theme-text-primary">
      <div className="theme-welcome-card flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-5 sm:p-6">
        <div>
          <h2 id="admin-users-title" className="text-2xl font-bold tracking-tight sm:text-3xl">User Management</h2>
          {data && <p className="mt-3 text-sm font-semibold">{numberFormat.format(totalRecords)} matching records</p>}
        </div>
        <button type="button" className={button} onClick={load} disabled={loading}>
          {loading && data ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {error && (
        <div className="theme-error-surface theme-border-error flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
          <p role="alert" className="text-sm theme-text-error">
            {data ? "Refresh failed. Showing previously loaded results." : "Users could not be loaded."}
          </p>
          <button type="button" className={button} onClick={load}>Retry</button>
        </div>
      )}

      {loading && !data && <p role="status" className="sr-only">Loading users</p>}
      <section aria-label="Users" aria-busy={loading} className="theme-card-surface min-w-0 rounded-2xl border">
        <div className="flex flex-wrap items-end gap-3 p-4 sm:p-5">
          <label className="flex min-w-0 flex-[1_1_16rem] flex-col gap-1.5 text-sm font-medium">
            Search by name or email
            <input type="search" className={input} value={draft} placeholder="Search users"
              onChange={(event) => setDraft(Array.from(event.target.value).slice(0, 100).join(""))} />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Role
            <select className={input} value={query.role} onChange={(event) => updateQuery({ role: event.target.value })}>
              <option value="">All Roles</option>
              <option value="user">Regular Users</option>
              <option value="admin">Administrators</option>
            </select>
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Account Status
            <select className={input} value={query.accountStatus} onChange={(event) => updateQuery({ accountStatus: event.target.value })}>
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
            </select>
          </label>
          <button type="button" className={button} onClick={clearFilters}
            disabled={!draft && !query.role && !query.accountStatus}>Clear Filters</button>
        </div>
        <UsersTable query={query} users={data?.users} loading={loading && !data}
          emptyMessage={emptyMessage} onSort={sortBy} listingScope={listingScope} />
        <footer className="theme-border flex flex-wrap items-center justify-between gap-4 border-t p-4 sm:p-5">
          <label className="flex items-center gap-2 text-sm theme-text-secondary">
            Rows per page
            <select className={input} value={query.limit} onChange={(event) => updateQuery({ limit: Number(event.target.value) })}>
              {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </label>
          <nav aria-label="User pagination" className="flex flex-wrap items-center gap-2">
            <button type="button" className={button} disabled={!data || query.page <= 1}
              onClick={() => goToPage(query.page - 1)}>Previous</button>
            <p className="px-2 text-sm theme-text-secondary" aria-live="polite">
              {data ? `Page ${query.page} of ${totalPages} · ${numberFormat.format(totalRecords)} matching records` : `Page ${query.page}`}
            </p>
            <button type="button" className={button} disabled={!data || query.page >= totalPages || query.page >= maxPage}
              onClick={() => goToPage(query.page + 1)}>Next</button>
            {outOfRange && <button type="button" className={button} onClick={() => goToPage(1)}>First page</button>}
          </nav>
          {totalPages > maxPage && (
            <p className="basis-full text-sm theme-text-secondary">
              Pagination is limited to an offset of 10,000 records. Narrow your search or filters to reach later results.
            </p>
          )}
        </footer>
      </section>
    </section>
  );
}

export default function AdminUsersPage() {
  const { capability, listingScope } = useOutletContext();
  const { key, state } = useLocation();
  const initialQuery = validateUsersReturnState(state, listingScope)?.userQuery ?? DEFAULT_USER_QUERY;
  return <AdminUsers key={key} capability={capability} listingScope={listingScope} initialQuery={initialQuery} />;
}
