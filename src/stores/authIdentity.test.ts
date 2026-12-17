import { describe, expect, it } from "vitest";
import {
  backendIdentityFromJwt,
  backendIdentityFromResponse,
  canonicalUserUuidFromJwt,
  legacyUserIdFromJwt,
} from "./authIdentity";

function token(payload: Record<string, unknown>): string {
  const encoded = btoa(JSON.stringify(payload))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `header.${encoded}.signature`;
}

describe("backendIdentityFromJwt", () => {
  it("uses sub and tenant_id claims", () => {
    expect(backendIdentityFromJwt(token({ sub: "user-a", tenant_id: "tenant-a" }))).toEqual({
      userId: "user-a",
      tenantId: "tenant-a",
    });
  });

  it("prefers user_uuid and company_uuid over legacy claims", () => {
    expect(
      backendIdentityFromJwt(
        token({
          sub: "legacy-sub",
          user_uuid: "abc123",
          company_uuid: "co456",
          tenant_id: "default",
        }),
      ),
    ).toEqual({ userId: "abc123", tenantId: "co456" });
    expect(canonicalUserUuidFromJwt(token({ sub: "412", user_id: 412, user_uuid: "abc123" }))).toBe(
      "abc123",
    );
    expect(
      legacyUserIdFromJwt(token({ sub: "412", user_id: 412, user_uuid: "abc123" }), "abc123"),
    ).toBe("412");
    expect(
      legacyUserIdFromJwt(token({ sub: "other-user", user_uuid: "abc123" }), "different-user"),
    ).toBe("");
  });

  it("falls back to user_id and the default tenant", () => {
    expect(backendIdentityFromJwt(token({ user_id: 42 }))).toEqual({
      userId: "42",
      tenantId: "default",
    });
    expect(canonicalUserUuidFromJwt(token({ user_id: 42 }))).toBe("");
  });

  it("fails closed when the user identity is missing", () => {
    expect(backendIdentityFromJwt(token({ exp: 1 }))).toBeNull();
    expect(backendIdentityFromJwt("opaque-token")).toBeNull();
  });

  it("reads the production auth/me envelope", () => {
    expect(
      backendIdentityFromResponse({
        data: { user: { id: 9527, tenant_id: "default" } },
      }),
    ).toEqual({ userId: "9527", tenantId: "default" });
  });

  it("reads switch_company company object", () => {
    expect(
      backendIdentityFromResponse({
        user_uuid: "u1",
        company: { company_uuid: "c1", company_user_uuid: "m1" },
      }),
    ).toEqual({ userId: "u1", tenantId: "c1" });
  });
});
