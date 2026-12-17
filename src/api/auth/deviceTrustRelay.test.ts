/**
 * Q-104 受信设备凭证：login / change_password / logout 经宿主 `credential_device_trust_op` 转发，
 * 其余 op 仍直连；前端从不接触凭证原值（注入与剔除都在宿主，见 `credentials/device_trust`）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), invokeCmd: vi.fn() }));

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: mocks.fetch }));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));

import { CMD } from "../../platform/commands";
import { isDeviceTrustOp } from "./deviceTrustRelay";
import {
  USER_BACKEND_CODE,
  UserBackendError,
  opChangePassword,
  opCompanies,
  opLogin,
  opLogout,
} from "./userBackend";

const BASE_URL = "https://ub.test/api/v1";
const OK_LOGIN = {
  code: 0,
  message: "ok",
  data: { access_token: "uat", refresh_token: "rt", user: { uuid: "u1", username: "alice" } },
};

function relayed(httpStatus: number, body: unknown, extra: Record<string, unknown> = {}) {
  mocks.invokeCmd.mockResolvedValue({
    httpStatus,
    body,
    retryAfter: null,
    requestId: "req-1",
    networkError: null,
    ...extra,
  });
}

function sentRequest() {
  const [command, args] = mocks.invokeCmd.mock.calls[0] ?? [];
  expect(command).toBe(CMD.CREDENTIAL_DEVICE_TRUST_OP);
  return args.request;
}

async function caught(promise: Promise<unknown>): Promise<UserBackendError> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof UserBackendError) return e;
    throw e;
  }
  throw new Error("expected UserBackendError");
}

afterEach(() => {
  mocks.fetch.mockReset();
  mocks.invokeCmd.mockReset();
});

describe("isDeviceTrustOp", () => {
  it("只认 login / change_password / logout", () => {
    expect(["login", "change_password", "logout"].every(isDeviceTrustOp)).toBe(true);
    expect(["refresh", "companies", "switch_company", ""].some(isDeviceTrustOp)).toBe(false);
  });
});

describe("经宿主转发的 op", () => {
  it("login：交给宿主的 request 不带 token / client_type，结果照常解析", async () => {
    relayed(200, OK_LOGIN);
    const result = await opLogin(
      { username: "alice", password: "secret", refreshTtlDays: 7, deviceId: "dev-1" },
      { baseUrl: BASE_URL, token: "stale", deviceId: "dev-1" },
    );
    const request = sentRequest();
    expect(request).toMatchObject({
      baseUrl: BASE_URL,
      op: "login",
      token: null,
      deviceId: "dev-1",
    });
    expect(request.payload).toEqual({
      username: "alice",
      password: "secret",
      refresh_ttl_days: 7,
      device_id: "dev-1",
    });
    expect(request.payload).not.toHaveProperty("op");
    expect(result.userUuid).toBe("u1");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("change_password：带 user-first token 与 userUuid（宿主据此换存凭证）", async () => {
    relayed(200, { code: 0, message: "ok", data: { current_session_kept: true } });
    await opChangePassword(
      { oldPassword: "old", newPassword: "n3w" },
      { baseUrl: BASE_URL, token: "uat", userUuid: "u1" },
    );
    expect(sentRequest()).toMatchObject({
      op: "change_password",
      token: "uat",
      userUuid: "u1",
      payload: { old_password: "old", password: "n3w" },
    });
  });

  it("logout：带 refresh_token 是单设备登出；不带就是全部登出（宿主删本机凭证）", async () => {
    relayed(200, { code: 0, message: "ok", data: null });
    await opLogout({ refreshToken: "rt" }, { baseUrl: BASE_URL, token: "uat", userUuid: "u1" });
    expect(sentRequest()).toMatchObject({ op: "logout", payload: { refresh_token: "rt" } });

    mocks.invokeCmd.mockClear();
    await opLogout({}, { baseUrl: BASE_URL, token: "uat" });
    expect(sentRequest()).toMatchObject({ op: "logout", payload: {}, userUuid: null });
  });

  it("锁定（429 / 4222）：业务码与 Retry-After 原样交给上层", async () => {
    relayed(
      429,
      { code: USER_BACKEND_CODE.LOGIN_LOCKED, message: "locked", data: { details: {} } },
      { retryAfter: "120" },
    );
    const error = await caught(
      opLogin({ username: "alice", password: "x", refreshTtlDays: 7 }, { baseUrl: BASE_URL }),
    );
    expect(error.isLoginLocked).toBe(true);
    expect(error.retryAfterHeader).toBe("120");
  });

  it("宿主报网络失败或命令本身失败：code 0 / httpStatus 0（与直连 fetch 抛错同形）", async () => {
    relayed(0, null, { networkError: "connect timeout" });
    const offline = await caught(opLogout({ refreshToken: "rt" }, { baseUrl: BASE_URL }));
    expect([offline.code, offline.httpStatus, offline.message]).toEqual([0, 0, "connect timeout"]);

    mocks.invokeCmd.mockRejectedValue(new Error("ipc down"));
    const ipc = await caught(
      opLogin({ username: "alice", password: "x", refreshTtlDays: 7 }, { baseUrl: BASE_URL }),
    );
    expect([ipc.code, ipc.httpStatus]).toEqual([0, 0]);
  });

  it("baseUrl 为空时不发命令", async () => {
    const error = await caught(opLogout({ refreshToken: "rt" }, { baseUrl: "" }));
    expect(error.code).toBe(-1);
    expect(mocks.invokeCmd).not.toHaveBeenCalled();
  });
});

describe("其余 op 仍直连", () => {
  it("companies 走 fetch，不经宿主", async () => {
    mocks.fetch.mockResolvedValue({
      status: 200,
      headers: new Headers(),
      json: async () => ({ code: 0, message: "ok", data: { items: [] } }),
    });
    await expect(opCompanies({ baseUrl: BASE_URL, token: "uat" })).resolves.toEqual([]);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.invokeCmd).not.toHaveBeenCalled();
  });
});
