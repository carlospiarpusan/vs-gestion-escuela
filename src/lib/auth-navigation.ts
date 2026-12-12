export const DASHBOARD_ACCESS_REASON = "dashboard-access";
export const DASHBOARD_ACCESS_LOGIN = `/login?reason=${DASHBOARD_ACCESS_REASON}`;

export function navigateAfterSignIn() {
  // A new document clears router and data caches belonging to a previous account.
  window.location.replace("/dashboard");
}
