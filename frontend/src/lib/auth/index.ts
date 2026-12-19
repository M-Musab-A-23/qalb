import { getBackendUrl } from "@/lib/data/backend";
import { resetSharedSocket } from "@/lib/live/socket-client";
import { createRemoteAuth } from "./remote";
import type { AuthService } from "./types";

export { canAccess, DEFAULT_PATH } from "./access";
export { demoAccounts, DEMO_DEVICE_ID, DEMO_PATIENT_ID } from "./demo";
export { AuthError, type AuthErrorCode, type AuthFieldErrors } from "./errors";
export type {
  AuthService,
  LoginInput,
  RegisterInput,
  Role,
  User,
} from "./types";

let service: AuthService | null = null;

/**
 * The auth service the app uses: accounts live on the backend, which checks
 * passwords, assigns roles and issues the token every API call carries.
 */
export function getAuth(): AuthService {
  service ??= createRemoteAuth({
    baseUrl: getBackendUrl,
    // A socket opened for the previous account must not stay open.
    onSessionChange: resetSharedSocket,
  });
  return service;
}
