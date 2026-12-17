import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: mocks.fetch }));

import { PASSWORD_CHANGED_SOURCE, onPasswordChangedDetected } from "./passwordChanged";
import { USER_BACKEND_CODE, UserBackendError, opCompanies, unwrapEnvelope } from "./userBackend";

/** UB 契约（userbackend `docs/api/management/users.md`「改密下线的客户端处理」）。 */
const ACCESS_401 = {
  code: 401,
  message: "token revoked",
  data: { error: "PASSWORD_CHANGED", request_id: "r1", details: {} },
};
const REFRESH_4221 = {
  code: 4221,
  message: "password changed, please log in again",
  data: { error: "PASSWORD_CHANGED", request_id: "r2", details: {} },
};
const PLAIN_REVOKED_401 = { code: 401, message: "token revoked", data: null };

function caught(fn: () => unknown): UserBackendError {
  try {
    fn();
  } catch (e) {
    if (e instanceof UserBackendError) return e;
    throw e;
  }
  throw new Error("expected UserBackendError");
}

function respond(status: number, body: unknown) {
  mocks.fetch.mockResolvedValue({ status, headers: new Headers(), json: async () => body });
}

describe("userBackend：他处改密（0077）", () => {
  let dispose: (() => void) | null = null;
  afterEach(() => {
    dispose?.();
    dispose = null;
    mocks.fetch.mockReset();
  });

  it("4221 归入 isRefreshRejected，reason 为 PASSWORD_CHANGED", () => {
    const e = caught(() => unwrapEnvelope(401, REFRESH_4221));
    expect(e.code).toBe(USER_BACKEND_CODE.REFRESH_PASSWORD_CHANGED);
    expect(e.isRefreshRejected).toBe(true);
    expect(e.reason).toBe("PASSWORD_CHANGED");
  });

  it("access 401 带 reason；普通吊销与无包络响应 reason 为 null", () => {
    expect(caught(() => unwrapEnvelope(401, ACCESS_401)).reason).toBe("PASSWORD_CHANGED");
    expect(caught(() => unwrapEnvelope(401, PLAIN_REVOKED_401)).reason).toBeNull();
    expect(caught(() => unwrapEnvelope(502, "<html>")).reason).toBeNull();
    expect(caught(() => unwrapEnvelope(401, PLAIN_REVOKED_401)).isRefreshRejected).toBe(false);
  });

  it("op 请求拿到 401 + PASSWORD_CHANGED：上报一次并照常抛错", async () => {
    const listener = vi.fn();
    dispose = onPasswordChangedDetected(listener);
    respond(401, ACCESS_401);
    await expect(opCompanies({ baseUrl: "https://ub.test/api/v1", token: "t" })).rejects.toThrow(
      UserBackendError,
    );
    expect(listener).toHaveBeenCalledExactlyOnceWith(PASSWORD_CHANGED_SOURCE.HTTP);
  });

  it("op 请求拿到普通 401：不上报", async () => {
    const listener = vi.fn();
    dispose = onPasswordChangedDetected(listener);
    respond(401, PLAIN_REVOKED_401);
    await expect(opCompanies({ baseUrl: "https://ub.test/api/v1", token: "t" })).rejects.toThrow(
      UserBackendError,
    );
    expect(listener).not.toHaveBeenCalled();
  });
});
