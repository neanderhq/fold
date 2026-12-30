export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
  /** The request never reached the app. */
  get offline() { return this.status === 0; }
}

/** The app asks for a new sign-in over the open page when this fires. */
export const signedOutEvent = "fold:signed-out";
export const signedInEvent = "fold:signed-in";

export const messageOf = (cause: unknown, fallback = "Something went wrong. Please try again.") => cause instanceof Error && cause.message ? cause.message : fallback;

export async function send(path: string, method = "GET", body?: unknown, options: { keepalive?: boolean } = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      cache: "no-store",
      keepalive: options.keepalive,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch { throw new ApiError("No connection. Check your internet and try again.", 0); }
  if (response.ok) return response;
  const data = await response.json().catch(() => ({})) as { error?: string; code?: string };
  if (response.status === 401 && !path.startsWith("/api/public/")) window.dispatchEvent(new Event(signedOutEvent));
  throw new ApiError(data.error || "Something went wrong. Please try again.", response.status, data.code);
}

export async function api<T>(path: string, method = "GET", body?: unknown, options?: { keepalive?: boolean }): Promise<T> {
  return (await send(path, method, body, options)).json() as Promise<T>;
}
