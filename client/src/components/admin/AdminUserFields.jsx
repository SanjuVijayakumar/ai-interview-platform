const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });

export function AdminUserRoleBadge({ role }) {
  const label = role === "admin" ? "Administrator" : role === "user" ? "Regular user" : "Unknown";
  const color = role === "admin" ? "theme-accent-soft-surface theme-text-accent" : "theme-raised-surface theme-text-secondary";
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

export function AdminDate({ value }) {
  return value ? <time dateTime={value}>{dateFormat.format(new Date(value))}</time> : "Date unavailable";
}
