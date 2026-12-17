import { describe, expect, it } from "vitest";
import {
  canRestoreStoredSession,
  SEVEN_DAYS_MS,
  storedSessionExpiresAtMs,
  type AuthSession,
} from "./authPersistence";

function session(overrides: Partial<AuthSession> = {}): AuthSession {
  return {
    accessToken: "access",
    refreshToken: "refresh",
    username: "alice",
    savedAt: Date.parse("2026-08-01T00:00:00Z"),
    ...overrides,
  };
}

describe("stored auth session expiry", () => {
  it("uses the server refresh deadline for a 30-day session", () => {
    const value = session({ refreshExpiresAt: "2026-08-31T00:00:00Z" });
    expect(canRestoreStoredSession(value, Date.parse("2026-08-20T00:00:00Z"))).toBe(true);
    expect(canRestoreStoredSession(value, Date.parse("2026-09-01T00:00:00Z"))).toBe(false);
  });

  it("keeps the conservative seven-day fallback for old keyring records", () => {
    const value = session({ refreshExpiresAt: undefined });
    expect(storedSessionExpiresAtMs(value)).toBe(value.savedAt + SEVEN_DAYS_MS);
    expect(canRestoreStoredSession(value, value.savedAt + SEVEN_DAYS_MS + 1)).toBe(false);
  });

  it("normalizes legacy broker records whose savedAt was written in Unix seconds", () => {
    const savedAtSeconds = Date.parse("2026-08-01T00:00:00Z") / 1000;
    const value = session({ savedAt: savedAtSeconds, refreshExpiresAt: undefined });
    expect(storedSessionExpiresAtMs(value)).toBe(savedAtSeconds * 1000 + SEVEN_DAYS_MS);
  });
});
