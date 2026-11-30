const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium", timeStyle: "medium", timeZone: "UTC",
});

export function AdminUserRoleBadge({ role }) {
  const label = role === "admin" ? "Administrator" : role === "user" ? "Regular user" : "Unknown";
  const color = role === "admin" ? "theme-accent-soft-surface theme-text-accent" : "theme-raised-surface theme-text-secondary";
  return <span className={`inline-block whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold ${color}`}>{label}</span>;
}

export function AdminAccountStatusBadge({ status }) {
  const label = status === "active" ? "Active" : status === "suspended" ? "Suspended" : "Unavailable";
  const color = status === "active" ? "theme-success-surface theme-text-success"
    : status === "suspended" ? "theme-error-surface theme-text-error" : "theme-raised-surface theme-text-secondary";
  return <span className={`inline-block whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold ${color}`}>{label}</span>;
}

export function AdminUserAvatar({ name, large = false }) {
  const initials = name?.trim().split(/\s+/).slice(0, 2)
    .map((word) => Array.from(word)[0]).join("").toUpperCase() ?? "?";
  const size = large ? "h-14 w-14 text-lg" : "h-9 w-9 text-xs";
  return <span aria-hidden="true"
    className={`theme-accent-soft-surface theme-text-accent grid shrink-0 place-items-center rounded-full font-bold ${size}`}>
    {initials}
  </span>;
}

export function AdminDate({ value, includeTime = false }) {
  if (!value) return "Date unavailable";
  const formatted = (includeTime ? dateTimeFormat : dateFormat).format(new Date(value));
  return <time dateTime={value}>{includeTime ? formatted + " UTC" : formatted}</time>;
}

export function AdminDetailField({ label, children, className = "" }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <dt className="text-sm theme-text-secondary">{label}</dt>
      <dd className="mt-1 wrap-anywhere font-medium">{children}</dd>
    </div>
  );
}

export function AdminStatsCard({ title, fields, wide = false }) {
  return (
    <section aria-label={title} className={`theme-card-surface min-w-0 rounded-2xl border p-5 ${wide ? "lg:col-span-2" : ""}`}>
      <h3 className="text-lg font-semibold">{title}</h3>
      <dl className={`mt-4 grid grid-cols-2 gap-4 ${wide ? "sm:grid-cols-3 xl:grid-cols-4" : "sm:grid-cols-3"}`}>
        {fields.map(([label, value]) => (
          <div key={label} className="theme-inset-surface min-w-0 rounded-xl p-3">
            <dt className="text-sm theme-text-secondary">{label}</dt>
            <dd className="mt-1 wrap-anywhere text-xl font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
