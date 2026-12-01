export function resolveAuthBaseURL() {
  return process.env.FOLD_APP_URL || (process.env.NODE_ENV !== "production" ? "http://127.0.0.1:3000" : undefined);
}
