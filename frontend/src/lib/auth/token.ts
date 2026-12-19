// Where the backend access token lives in the browser. "Keep me signed in"
// puts it in localStorage; otherwise it lasts only for this tab's session.
// The token proves who the user is to the backend; the backend, not this
// file, decides what the user may see.

export const TOKEN_KEY = "qalb.auth.token";

function stores(): Storage[] {
  if (typeof window === "undefined") return [];
  const found: Storage[] = [];
  try {
    found.push(window.sessionStorage);
  } catch {
    // Storage blocked.
  }
  try {
    found.push(window.localStorage);
  } catch {
    // Storage blocked.
  }
  return found;
}

export function readToken(): string | null {
  for (const store of stores()) {
    try {
      const value = store.getItem(TOKEN_KEY);
      if (value) return value;
    } catch {
      // Ignore and try the next store.
    }
  }
  return null;
}

/** Throws if the browser blocks storage, so the caller can say so. */
export function writeToken(token: string, remember: boolean): void {
  clearToken();
  const target = remember ? window.localStorage : window.sessionStorage;
  target.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  for (const store of stores()) {
    try {
      store.removeItem(TOKEN_KEY);
    } catch {
      // Ignore.
    }
  }
}

let unauthorizedHandler: (() => void) | null = null;

/** The auth service registers here to hear about expired or revoked tokens. */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

/** Called by the data layer when the backend answers 401. */
export function notifyUnauthorized(): void {
  unauthorizedHandler?.();
}
