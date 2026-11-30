export const adminButton = "theme-secondary-button theme-focus-ring inline-flex min-h-11 items-center rounded-xl border px-4 py-2 text-sm font-semibold disabled:opacity-60";
export const adminInput = "theme-input theme-focus-ring min-h-11 rounded-xl border px-3 py-2 text-sm";
export const adminCard = "theme-card-surface min-w-0 rounded-2xl border";
const numberFormat = new Intl.NumberFormat();
export const formatAdminNumber = (number) => number === null ? "Unavailable" : numberFormat.format(number);

export const STATUS_LABELS = {
  scheduled: "Scheduled", "in-progress": "In progress", completed: "Completed",
  "not-requested": "Not requested", pending: "Pending", failed: "Failed", unknown: "Unknown",
};

export function formatDuration(seconds) {
  if (seconds === null) return "Unavailable";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const remainder = seconds % 60;
  return [hours && `${formatAdminNumber(hours)}h`, minutes && `${minutes}m`,
    (remainder || !hours && !minutes) && `${formatAdminNumber(remainder)}s`].filter(Boolean).join(" ");
}
