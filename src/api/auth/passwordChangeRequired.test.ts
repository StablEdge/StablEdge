// Q-91 强制改密（403 + 4223）两种信封的识别与上报口径。
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isPasswordChangeRequiredBody,
  isPasswordChangeRequiredCode,
  isPasswordChangeRequiredResponse,
  onPasswordChangeRequiredDetected,
  PASSWORD_CHANGE_REQUIRED_SOURCE,
  reportIfPasswordChangeRequired,
  reportIfPasswordChangeRequiredCode,
  reportIfPasswordChangeRequiredResponse,
} from "./passwordChangeRequired";
import { UserBackendError } from "./userBackendError";

const UB_BODY = {
  code: 4223,
  message: "password change required",
  data: { error: "PASSWORD_CHANGE_REQUIRED" },
};
const DAB_CODE_ONLY = { detail: { code: 4223, dab_code: "ENTITLEMENT_UNAVAILABLE" } };
const DAB_CODE_AND_ERROR = {
  detail: { code: 4223, error: "PASSWORD_CHANGE_REQUIRED", dab_code: "ENTITLEMENT_UNAVAILABLE" },
};

describe("强制改密信封识别", () => {
  let unlisten: (() => void) | null = null;
  afterEach(() => {
    unlisten?.();
    unlisten = null;
  });

  it("UB 直连信封：顶层 code / data.error 任一命中", () => {
    expect(isPasswordChangeRequiredResponse(403, UB_BODY)).toBe(true);
    expect(isPasswordChangeRequiredBody({ code: 4223 })).toBe(true);
    expect(isPasswordChangeRequiredBody({ data: { error: "PASSWORD_CHANGE_REQUIRED" } })).toBe(
      true,
    );
  });

  it("DAB 转发信封：只带 code、或 code + error 都命中", () => {
    expect(isPasswordChangeRequiredResponse(403, DAB_CODE_ONLY)).toBe(true);
    expect(isPasswordChangeRequiredResponse(403, DAB_CODE_AND_ERROR)).toBe(true);
    expect(isPasswordChangeRequiredBody({ detail: { error: "PASSWORD_CHANGE_REQUIRED" } })).toBe(
      true,
    );
  });

  it("DAB 个人对话预检（Q-305）：detail.code 是字符串原码也命中", () => {
    const body = { detail: { code: "PASSWORD_CHANGE_REQUIRED", message: "…", retryable: false } };
    expect(isPasswordChangeRequiredResponse(403, body)).toBe(true);
    expect(isPasswordChangeRequiredBody({ detail: { code: "REAL_NAME_REQUIRED" } })).toBe(false);
  });

  it("dab_code 不参与判定", () => {
    expect(isPasswordChangeRequiredBody({ detail: { dab_code: "PASSWORD_CHANGE_REQUIRED" } })).toBe(
      false,
    );
    expect(isPasswordChangeRequiredBody({ detail: { dab_code: 4223 } })).toBe(false);
  });

  it("非 403 不命中（同码出现在 401 / 200 上不算）", () => {
    expect(isPasswordChangeRequiredResponse(401, UB_BODY)).toBe(false);
    expect(isPasswordChangeRequiredResponse(200, DAB_CODE_ONLY)).toBe(false);
    expect(new UserBackendError(4223, 401, "x").isPasswordChangeRequired).toBe(false);
    expect(new UserBackendError(4223, 403, "x").isPasswordChangeRequired).toBe(true);
  });

  it("宿主 / Sidecar 两个错误码，加 DAB 原码（Sidecar 原样转的对话流错误）", () => {
    expect(isPasswordChangeRequiredCode("CREDENTIAL_PASSWORD_CHANGE_REQUIRED")).toBe(true);
    expect(isPasswordChangeRequiredCode("KNOWLEDGE_PASSWORD_CHANGE_REQUIRED")).toBe(true);
    expect(isPasswordChangeRequiredCode("PASSWORD_CHANGE_REQUIRED")).toBe(true);
    expect(isPasswordChangeRequiredCode("CREDENTIAL_SESSION_INVALID")).toBe(false);
    expect(isPasswordChangeRequiredCode(null)).toBe(false);
  });

  it("命中时以 HTTP 来源上报；Response 版本克隆读取，不消耗原响应体", async () => {
    const listener = vi.fn();
    unlisten = onPasswordChangeRequiredDetected(listener);

    expect(reportIfPasswordChangeRequired(401, UB_BODY)).toBe(false);
    expect(listener).not.toHaveBeenCalled();

    const resp = new Response(JSON.stringify(DAB_CODE_ONLY), { status: 403 });
    await expect(reportIfPasswordChangeRequiredResponse(resp)).resolves.toBe(true);
    expect(listener).toHaveBeenCalledExactlyOnceWith(PASSWORD_CHANGE_REQUIRED_SOURCE.HTTP);
    await expect(resp.json()).resolves.toEqual(DAB_CODE_ONLY);
  });

  it("错误码版本：命中时以 ERROR_CODE 来源上报，其它码不上报", () => {
    const listener = vi.fn();
    unlisten = onPasswordChangeRequiredDetected(listener);

    expect(reportIfPasswordChangeRequiredCode("CREDENTIAL_SESSION_INVALID")).toBe(false);
    expect(reportIfPasswordChangeRequiredCode(undefined)).toBe(false);
    expect(listener).not.toHaveBeenCalled();

    expect(reportIfPasswordChangeRequiredCode("KNOWLEDGE_PASSWORD_CHANGE_REQUIRED")).toBe(true);
    expect(listener).toHaveBeenCalledExactlyOnceWith(PASSWORD_CHANGE_REQUIRED_SOURCE.ERROR_CODE);
  });

  it("403 但响应体不是 JSON：不是改密信号", async () => {
    const resp = new Response("<html>forbidden</html>", { status: 403 });
    await expect(reportIfPasswordChangeRequiredResponse(resp)).resolves.toBe(false);
  });
});
