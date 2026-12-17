import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  invokeCmd: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: mocks.fetch,
}));

// Q-104 起 login 经宿主 `credential_device_trust_op` 转发，不再直连 fetch。
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));

import { CMD } from "../../platform/commands";
import {
  USER_BACKEND_CODE,
  UserBackendError,
  opLogin,
  parseCompany,
  parseLoginResult,
  parseRefreshResult,
  parseSwitchCompanyResult,
  unwrapEnvelope,
} from "./userBackend";

describe("opLogin", () => {
  it("does not trigger the legacy desktop real-name gate in 0.4.0", async () => {
    mocks.invokeCmd.mockResolvedValue({
      httpStatus: 200,
      body: {
        code: 0,
        message: "ok",
        data: {
          access_token: "uat",
          refresh_token: "rt",
          companies: [],
          user: {},
          auth_status: { real_person_verified: false },
        },
      },
      retryAfter: null,
      requestId: null,
      networkError: null,
    });

    await opLogin(
      { username: "alice", password: "secret", refreshTtlDays: 7 },
      { baseUrl: "https://example.test/api/v1" },
    );

    const [command, args] = mocks.invokeCmd.mock.calls[0] ?? [];
    expect(command).toBe(CMD.CREDENTIAL_DEVICE_TRUST_OP);
    expect(args.request.op).toBe("login");
    expect(args.request.payload).not.toHaveProperty("client_type");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});

describe("unwrapEnvelope", () => {
  it("returns data when code is 0", () => {
    expect(unwrapEnvelope(200, { code: 0, message: "ok", data: { a: 1 } })).toEqual({ a: 1 });
  });

  it("throws UserBackendError with business code on 4506", () => {
    try {
      unwrapEnvelope(403, { code: 4506, message: "请先完成实名认证后再登录桌面端", data: null });
      throw new Error("expected throw");
    } catch (e) {
      expect(e).toBeInstanceOf(UserBackendError);
      const err = e as UserBackendError;
      expect(err.code).toBe(USER_BACKEND_CODE.REAL_NAME_REQUIRED);
      expect(err.isRealNameRequired).toBe(true);
      expect(err.message).toBe("请先完成实名认证后再登录桌面端");
    }
  });

  it("marks 4220 as session compromised", () => {
    try {
      unwrapEnvelope(401, { code: 4220, message: "replayed", data: null });
      throw new Error("expected throw");
    } catch (e) {
      expect((e as UserBackendError).isSessionCompromised).toBe(true);
      expect((e as UserBackendError).isRefreshRejected).toBe(true);
    }
  });

  it("synthesizes a negative code when the envelope is missing", () => {
    try {
      unwrapEnvelope(401, { detail: "missing auth token" });
      throw new Error("expected throw");
    } catch (e) {
      expect((e as UserBackendError).code).toBe(-401);
      expect((e as UserBackendError).message).toBe("missing auth token");
    }
  });
});

describe("parseLoginResult", () => {
  it("maps the documented login payload", () => {
    const result = parseLoginResult({
      access_token: "uat",
      refresh_token: "rt",
      expires_in: 3600,
      refresh_expires_at: "2026-08-26T13:00:00+00:00",
      refresh_expires_in: 604800,
      refresh_ttl_days: 7,
      companies: [
        {
          company_uuid: "c1",
          company_user_uuid: "m1",
          company_name: "Acme",
          short_name: "AC",
          logo_url: "",
          status: 1,
          company_status: 1,
        },
        { company_uuid: "c2", company_user_uuid: "m2", member: { nickname: "小爱" } },
      ],
      user: { uuid: "u1", username: "alice", real_name: "艾丽丝" },
      auth_status: { real_person_verified: true, status: "verified" },
    });
    expect(result.accessToken).toBe("uat");
    expect(result.refreshToken).toBe("rt");
    expect(result.userUuid).toBe("u1");
    expect(result.realPersonVerified).toBe(true);
    expect(result.realName).toBe("艾丽丝");
    expect(result.companies[1]?.nickname).toBe("小爱");
    expect(result.companies.slice(0, 1)).toEqual([
      {
        companyUuid: "c1",
        companyUserUuid: "m1",
        companyName: "Acme",
        shortName: "AC",
        logoUrl: "",
        status: 1,
        companyStatus: 1,
        ownershipDepartment: null,
      },
    ]);
  });

  it("rejects a payload without tokens", () => {
    expect(() => parseLoginResult({ user: { uuid: "u1" } })).toThrow(UserBackendError);
  });
});

describe("parseSwitchCompanyResult / parseRefreshResult / parseCompany", () => {
  it("maps switch_company data including ownership_department", () => {
    const result = parseSwitchCompanyResult({
      access_token: "ent",
      expires_in: 3600,
      company: {
        company_uuid: "c1",
        company_user_uuid: "m1",
        company_name: "Acme",
        ownership_department: {
          department_uuid: "d1",
          department_code: "A1",
          department_name: "研发部",
          level: 2,
        },
      },
    });
    expect(result.accessToken).toBe("ent");
    expect(result.company.companyName).toBe("Acme");
    expect(result.company.ownershipDepartment).toEqual({
      departmentUuid: "d1",
      departmentCode: "A1",
      departmentName: "研发部",
      level: 2,
    });
  });

  it("maps refresh data without companies", () => {
    const result = parseRefreshResult({
      access_token: "new-uat",
      refresh_token: "new-rt",
      refresh_expires_at: "2026-08-26T13:00:00+00:00",
    });
    expect(result).toEqual({
      accessToken: "new-uat",
      expiresIn: 0,
      refreshToken: "new-rt",
      refreshExpiresAt: "2026-08-26T13:00:00+00:00",
      // 旧服务端不下发强制改密标志（Q-91）：按未知 `null`，由调用方决定。
      mustChangePassword: null,
    });
  });

  it("drops a company missing uuids", () => {
    expect(parseCompany({ company_name: "Acme" })).toBeNull();
  });
});
