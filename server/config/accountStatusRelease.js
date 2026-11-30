export function accountManagementEnabled() {
  return process.env.NODE_ENV === "production" && process.env.ACCOUNT_STATUS_MUTATIONS_ENABLED === "true";
}
