import { beforeAll, describe, expect, it } from "vitest";
import { UserBackendError } from "../api/auth/userBackend";
import { initI18n } from "../i18n";
import { CommandError } from "../platform/invoke";
import {
  STAGE,
  companyEstablishmentFailureDetail,
  switchCompanyFailedMessage,
  withFailureDetail,
} from "./companyEstablishmentFailure";

describe("companyEstablishmentFailureDetail", () => {
  it("names the Host scope sub-stage carried in command error details", () => {
    const error = new CommandError({
      code: "AUTH_SCOPE_SWITCH_FAILED",
      message: "账号作用域切换失败（sidecar）: C:\\Users\\someone\\AppData 启动结果未知",
      retryable: false,
      details: { key: "sidecar" },
    });
    const detail = companyEstablishmentFailureDetail(STAGE.HOST_SCOPE, error);
    expect(detail).toBe("host_scope · AUTH_SCOPE_SWITCH_FAILED · sidecar");
    expect(detail).not.toContain("AppData");
  });

  it("reports HTTP status and business code for backend failures", () => {
    const error = new UserBackendError(4822, 503, "model access policy unavailable");
    expect(companyEstablishmentFailureDetail(STAGE.PERSIST_SESSION, error)).toBe(
      "persist_session · HTTP 503 · 4822",
    );
  });

  it("omits synthetic negative codes and marks network failures", () => {
    expect(
      companyEstablishmentFailureDetail(
        STAGE.SWITCH_COMPANY,
        new UserBackendError(-502, 502, "bad gateway"),
      ),
    ).toBe("switch_company · HTTP 502");
    expect(
      companyEstablishmentFailureDetail(
        STAGE.SWITCH_COMPANY,
        new UserBackendError(0, 0, "fetch failed"),
      ),
    ).toBe("switch_company · network");
  });

  it("falls back to the error name and tolerates non-errors", () => {
    expect(
      companyEstablishmentFailureDetail(STAGE.HOST_SWITCH, new TypeError("x is undefined")),
    ).toBe("host_switch · TypeError");
    expect(companyEstablishmentFailureDetail(STAGE.HOST_SWITCH, "boom")).toBe("host_switch");
  });

  it("appends the reference after the localized message", () => {
    expect(withFailureDetail("切换企业失败，请重试。", "switch_company · network")).toBe(
      "切换企业失败，请重试。 [switch_company · network]",
    );
  });
});

describe("switchCompanyFailedMessage", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("switch_company 被实名门禁拒绝（4501 / 4506）时给统一的「请先完成实名认证」（Q-99）", () => {
    for (const code of [4501, 4506]) {
      const error = new UserBackendError(code, 403, "real person required");
      expect(switchCompanyFailedMessage(STAGE.SWITCH_COMPANY, error)).toBe("请先完成实名认证");
    }
  });

  it("其它失败仍是「切换企业失败」加诊断引用", () => {
    const error = new UserBackendError(4822, 503, "model access policy unavailable");
    expect(switchCompanyFailedMessage(STAGE.SWITCH_COMPANY, error)).toBe(
      "切换企业失败，请重试。 [switch_company · HTTP 503 · 4822]",
    );
  });
});
