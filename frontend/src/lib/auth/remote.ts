import { AuthError, type AuthFieldErrors } from "./errors";
import { demoAccounts } from "./demo";
import {
  clearToken,
  readToken,
  setUnauthorizedHandler,
  writeToken,
} from "./token";
import type { AuthService, LoginInput, RegisterInput, Role, User } from "./types";

export type RemoteAuthOptions = {
  /** Base URL of the backend, without a trailing slash. */
  baseUrl: () => string;
  fetchImpl?: typeof fetch;
  /** Called after the signed-in account changes, e.g. to reconnect sockets. */
  onSessionChange?: () => void;
};

type AuthResponse = { token: string; user: User };

const UNREACHABLE =
  "Cannot reach the QALB server. Check that the backend is running and try again.";

/**
 * Accounts on the backend: passwords are checked and roles are assigned
 * by the server, which issues a signed token the app sends on every request.
 */
export function createRemoteAuth(options: RemoteAuthOptions): AuthService {
  const fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const listeners = new Set<() => void>();
  let cachedUser: User | null = null;

  function notify(): void {
    options.onSessionChange?.();
    listeners.forEach((listener) => listener());
  }

  function endSession(): void {
    const hadSession = readToken() !== null || cachedUser !== null;
    clearToken();
    cachedUser = null;
    if (hadSession) notify();
  }

  // A 401 from any data request means the token expired or was revoked.
  setUnauthorizedHandler(endSession);

  async function post(path: string, body: unknown): Promise<Response> {
    try {
      return await fetchImpl(`${options.baseUrl()}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
      });
    } catch {
      throw new AuthError("server_unavailable", UNREACHABLE);
    }
  }

  async function readError(response: Response): Promise<{ error?: string; fields?: AuthFieldErrors }> {
    try {
      return (await response.json()) as { error?: string; fields?: AuthFieldErrors };
    } catch {
      return {};
    }
  }

  function startSession(data: AuthResponse, remember: boolean): User {
    try {
      writeToken(data.token, remember);
    } catch {
      throw new AuthError(
        "storage_unavailable",
        "This browser is blocking storage, so you could not be signed in.",
      );
    }
    cachedUser = data.user;
    notify();
    return data.user;
  }

  async function login(input: LoginInput): Promise<User> {
    const response = await post("/api/auth/login", {
      email: input.email,
      password: input.password,
    });
    if (response.ok) {
      return startSession((await response.json()) as AuthResponse, input.remember ?? true);
    }
    const body = await readError(response);
    if (response.status === 401) {
      throw new AuthError("invalid_credentials", "Email or password is incorrect.");
    }
    if (response.status === 400) {
      throw new AuthError("invalid_input", body.error ?? "Check the highlighted fields.", body.fields);
    }
    throw new AuthError("server_unavailable", body.error ?? UNREACHABLE);
  }

  return {
    async register(input: RegisterInput): Promise<User> {
      const response = await post("/api/auth/register", {
        name: input.name,
        email: input.email,
        password: input.password,
      });
      if (response.ok) {
        return startSession((await response.json()) as AuthResponse, true);
      }
      const body = await readError(response);
      if (response.status === 409) {
        throw new AuthError(
          "email_taken",
          body.error ?? "An account with this email already exists.",
          body.fields ?? { email: "An account with this email already exists" },
        );
      }
      if (response.status === 400) {
        throw new AuthError("invalid_input", body.error ?? "Check the highlighted fields.", body.fields);
      }
      throw new AuthError("server_unavailable", body.error ?? UNREACHABLE);
    },

    login,

    async loginDemo(role: Role): Promise<User> {
      // The demo accounts are ordinary accounts created by `npm run seed`
      // in backend/; their passwords are public, so they are for demos only.
      const demo = demoAccounts[role];
      try {
        return await login({ email: demo.email, password: demo.password, remember: false });
      } catch (error) {
        if (error instanceof AuthError && error.code === "invalid_credentials") {
          throw new AuthError(
            "invalid_credentials",
            "The demo accounts are not set up on the server. Run `npm run seed` in backend/.",
          );
        }
        throw error;
      }
    },

    async logout(): Promise<void> {
      endSession();
    },

    async currentUser(): Promise<User | null> {
      const token = readToken();
      if (!token) {
        cachedUser = null;
        return null;
      }
      if (cachedUser) return cachedUser;
      let response: Response;
      try {
        response = await fetchImpl(`${options.baseUrl()}/api/auth/me`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
      } catch {
        // Server unreachable: treat as signed out for now, but keep the token
        // so the session comes back once the backend is up again.
        return null;
      }
      if (response.status === 401) {
        clearToken();
        return null;
      }
      if (!response.ok) return null;
      const body = (await response.json()) as { user: User };
      cachedUser = body.user;
      return cachedUser;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
