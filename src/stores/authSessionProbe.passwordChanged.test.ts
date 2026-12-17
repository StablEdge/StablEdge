import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ opCompanies: vi.fn(), opRefresh: vi.fn() }));

vi.mock("../api/client", () => ({ apiClient: { baseUrl: "https://ub.test/api/v1" } }));
vi.mock("../i18n/t", () => ({ tAuth: (key: string) => key }));
vi.mock("../api/auth/userBackend", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/auth/userBackend")>()),
  opCompanies: mocks.opCompanies,
  opRefresh: mocks.opRefresh,
}));

import { SESSION_END_REASON } from "../api/auth/passwordChanged";
import { USER_BACKEND_CODE, UserBackendError } from "../api/auth/userBackend";
import { probeRestoredSession } from "./authSessionProbe";
import { sessionEndMessage } from "./authStoreSupport";

const PASSWORD_CHANGED = "PASSWORD_CHANGED";
const revoked401 = (reason: string | null) =>
  new UserBackendError(401, 401, "token revoked", reason);

describe("probeRestoredSession：他处改密（0077）", () => {
  beforeEach(() => {
    mocks.opCompanies.mockReset();
    mocks.opRefresh.mockReset();
  });

  it("access 401 + PASSWORD_CHANGED：直接判失效带原因，不再 refresh", async () => {
    mocks.opCompanies.mockRejectedValue(revoked401(PASSWORD_CHANGED));
    await expect(probeRestoredSession("at", "rt", "dev")).resolves.toEqual({
      kind: "invalid",
      reason: SESSION_END_REASON.PASSWORD_CHANGED,
    });
    expect(mocks.opRefresh).not.toHaveBeenCalled();
  });

  it("普通 401 仍先 refresh；refresh 返回 4221 时判失效带原因", async () => {
    mocks.opCompanies.mockRejectedValue(revoked401(null));
    mocks.opRefresh.mockRejectedValue(
      new UserBackendError(
        USER_BACKEND_CODE.REFRESH_PASSWORD_CHANGED,
        401,
        "password changed, please log in again",
        PASSWORD_CHANGED,
      ),
    );
    await expect(probeRestoredSession("at", "rt", "dev")).resolves.toEqual({
      kind: "invalid",
      reason: SESSION_END_REASON.PASSWORD_CHANGED,
    });
    expect(mocks.opRefresh).toHaveBeenCalledOnce();
  });

  it("refresh 4219：判失效但不带原因（登录已过期）", async () => {
    mocks.opCompanies.mockRejectedValue(revoked401(null));
    mocks.opRefresh.mockRejectedValue(
      new UserBackendError(USER_BACKEND_CODE.REFRESH_INVALID, 401, "refresh token invalid"),
    );
    await expect(probeRestoredSession("at", "rt", "dev")).resolves.toEqual({ kind: "invalid" });
  });
});

describe("sessionEndMessage", () => {
  it("改密与缺省各自选 key；keyring 未清掉时用带尾巴的变体", () => {
    expect(sessionEndMessage(SESSION_END_REASON.PASSWORD_CHANGED, true)).toBe(
      "error.passwordChanged",
    );
    expect(sessionEndMessage(SESSION_END_REASON.PASSWORD_CHANGED, false)).toBe(
      "error.passwordChangedKeyringFailed",
    );
    expect(sessionEndMessage(undefined, true)).toBe("error.sessionExpired");
    expect(sessionEndMessage(undefined, false)).toBe("error.sessionExpiredKeyringFailed");
  });
});
