import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAnalysesApi, fetchPatients, setDevicePairingApi } from "@/lib/data/backend";
import { demoAccounts } from "./demo";
import { AuthError } from "./errors";
import { createRemoteAuth } from "./remote";
import { installFakeWindow, removeFakeWindow, type MemoryStorage } from "./test-storage";
import { readToken, TOKEN_KEY } from "./token";
import type { User } from "./types";

const user: User = {
  id: "demo-patient",
  name: "Demo Patient",
  email: "patient@demo.qalb",
  role: "patient",
  demo: true,
  patientId: "P-0042",
  deviceId: "ESP32-01",
  createdAt: "2026-01-01T00:00:00.000Z",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type Call = { url: string; init?: RequestInit };

function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { impl, calls };
}

let storage: { local: MemoryStorage; session: MemoryStorage };

beforeEach(() => {
  storage = installFakeWindow();
});

afterEach(() => {
  removeFakeWindow();
});

describe("remote auth", () => {
  it("logs in with the server, keeps the token where asked, and signs out", async () => {
    const { impl, calls } = fakeFetch(() => json({ token: "tok-1", user }));
    const onSessionChange = vi.fn();
    const auth = createRemoteAuth({ baseUrl: () => "http://api", fetchImpl: impl, onSessionChange });
    const listener = vi.fn();
    auth.subscribe(listener);

    const signedIn = await auth.login({ email: "patient@demo.qalb", password: "pw", remember: true });
    expect(signedIn).toEqual(user);
    expect(calls[0].url).toBe("http://api/api/auth/login");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      email: "patient@demo.qalb",
      password: "pw",
    });
    expect(storage.local.getItem(TOKEN_KEY)).toBe("tok-1");
    expect(storage.session.getItem(TOKEN_KEY)).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(onSessionChange).toHaveBeenCalledTimes(1);
    expect(await auth.currentUser()).toEqual(user);

    await auth.logout();
    expect(readToken()).toBeNull();
    expect(await auth.currentUser()).toBeNull();
    expect(onSessionChange).toHaveBeenCalledTimes(2);
  });

  it("keeps a non-remembered session only in sessionStorage", async () => {
    const { impl } = fakeFetch(() => json({ token: "tok-2", user }));
    const auth = createRemoteAuth({ baseUrl: () => "http://api", fetchImpl: impl });
    await auth.login({ email: "a@b.co", password: "pw", remember: false });
    expect(storage.session.getItem(TOKEN_KEY)).toBe("tok-2");
    expect(storage.local.getItem(TOKEN_KEY)).toBeNull();
  });

  it("maps server errors to AuthError codes", async () => {
    const responses: Response[] = [
      json({ error: "Email or password is incorrect." }, 401),
      json({ error: "An account with this email already exists.", fields: { email: "taken" } }, 409),
      json({ error: "Check the highlighted fields.", fields: { password: "short" } }, 400),
    ];
    const { impl } = fakeFetch(() => responses.shift()!);
    const auth = createRemoteAuth({ baseUrl: () => "http://api", fetchImpl: impl });

    await expect(auth.login({ email: "a@b.co", password: "x" })).rejects.toMatchObject({
      code: "invalid_credentials",
    });
    await expect(auth.register({ name: "A", email: "a@b.co", password: "x" })).rejects.toMatchObject({
      code: "email_taken",
      fields: { email: "taken" },
    });
    await expect(auth.register({ name: "A", email: "a@b.co", password: "x" })).rejects.toMatchObject({
      code: "invalid_input",
      fields: { password: "short" },
    });
    expect(readToken()).toBeNull();
  });

  it("reports an unreachable server instead of signing in locally", async () => {
    const { impl } = fakeFetch(() => {
      throw new TypeError("Failed to fetch");
    });
    const auth = createRemoteAuth({ baseUrl: () => "http://api", fetchImpl: impl });
    const error = await auth.login({ email: "a@b.co", password: "x" }).catch((e) => e);
    expect(error).toBeInstanceOf(AuthError);
    expect(error.code).toBe("server_unavailable");
    expect(readToken()).toBeNull();
  });

  it("demo sign-in uses the seeded demo credentials and explains a missing seed", async () => {
    const { impl, calls } = fakeFetch(() => json({ error: "nope" }, 401));
    const auth = createRemoteAuth({ baseUrl: () => "http://api", fetchImpl: impl });
    await expect(auth.loginDemo("clinician")).rejects.toThrow(/npm run seed/);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      email: demoAccounts.clinician.email,
      password: demoAccounts.clinician.password,
    });
  });

  it("restores a stored session from /me and drops a token the server rejects", async () => {
    storage.local.setItem(TOKEN_KEY, "stored");
    const { impl, calls } = fakeFetch(() => json({ user }));
    const auth = createRemoteAuth({ baseUrl: () => "http://api", fetchImpl: impl });
    expect(await auth.currentUser()).toEqual(user);
    expect(calls[0].url).toBe("http://api/api/auth/me");
    expect(new Headers(calls[0].init?.headers).get("Authorization")).toBe("Bearer stored");

    storage.local.setItem(TOKEN_KEY, "expired");
    const rejecting = createRemoteAuth({
      baseUrl: () => "http://api",
      fetchImpl: fakeFetch(() => json({ error: "Invalid or expired token" }, 401)).impl,
    });
    expect(await rejecting.currentUser()).toBeNull();
    expect(readToken()).toBeNull();
  });

  it("a 401 from any data request ends the session", async () => {
    const { impl } = fakeFetch(() => json({ token: "tok-3", user }));
    const auth = createRemoteAuth({ baseUrl: () => "http://api", fetchImpl: impl });
    const listener = vi.fn();
    await auth.login({ email: "a@b.co", password: "pw" });
    auth.subscribe(listener);

    await expect(
      fetchPatients(async () => json({ error: "Invalid or expired token" }, 401)),
    ).rejects.toMatchObject({ status: 401 });
    expect(readToken()).toBeNull();
    expect(listener).toHaveBeenCalled();
    expect(await auth.currentUser()).toBeNull();
  });
});

describe("authenticated data requests", () => {
  it("send the stored token as a Bearer header", async () => {
    storage.session.setItem(TOKEN_KEY, "abc");
    const { impl, calls } = fakeFetch(() => json({ patients: [] }));
    await fetchPatients(impl);
    expect(new Headers(calls[0].init?.headers).get("Authorization")).toBe("Bearer abc");
  });

  it("clear analyses in one DELETE call", async () => {
    const { impl, calls } = fakeFetch(() => json({ deleted: 3 }));
    expect(await clearAnalysesApi(impl)).toBe(3);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/\/api\/analyses$/);
    expect(calls[0].init?.method).toBe("DELETE");
  });

  it("pair and unpair devices through the pairing endpoint", async () => {
    const device = { id: "ESP32-07", patientId: "P-0042" };
    const { impl, calls } = fakeFetch(() => json({ device }));
    expect(await setDevicePairingApi("ESP32-07", "P-0042", impl)).toEqual(device);
    expect(calls[0].url).toMatch(/\/api\/devices\/ESP32-07\/pairing$/);
    expect(calls[0].init?.method).toBe("PUT");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ patientId: "P-0042" });

    await setDevicePairingApi("ESP32-07", null, impl);
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({ patientId: null });
  });
});
