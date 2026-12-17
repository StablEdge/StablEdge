import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PASSWORD_CHANGED_SOURCE,
  SESSION_END_REASON,
  bodyErrorTag,
  isPasswordChangedBody,
  isPasswordChangedError,
  isPasswordChangedResponse,
  onPasswordChangedDetected,
  parseSessionEndReason,
  reportIfPasswordChanged,
  reportIfPasswordChangedResponse,
} from "./passwordChanged";

/** UB 直连 401（`users.md`「改密下线的客户端处理」）。 */
const UB_ACCESS_401 = {
  code: 401,
  message: "token revoked",
  data: { error: "PASSWORD_CHANGED", request_id: "r1", details: {} },
};
/** 经 DAB 透传（FastAPI `detail`）。 */
const DAB_401 = { detail: { code: 401, message: "token revoked", error: "PASSWORD_CHANGED" } };
/** 普通吊销：`data=null`，按原逻辑续期。 */
const PLAIN_REVOKED_401 = { code: 401, message: "token revoked", data: null };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("passwordChanged 识别", () => {
  it.each([
    ["UB data.error", UB_ACCESS_401, "PASSWORD_CHANGED"],
    ["DAB detail.error", DAB_401, "PASSWORD_CHANGED"],
    ["data=null", PLAIN_REVOKED_401, null],
    ["detail 为字符串", { detail: "Not authenticated" }, null],
    ["非对象", "PASSWORD_CHANGED", null],
    ["数组", [UB_ACCESS_401], null],
  ])("bodyErrorTag：%s", (_label, body, expected) => {
    expect(bodyErrorTag(body)).toBe(expected);
  });

  it("只认精确值 PASSWORD_CHANGED", () => {
    expect(isPasswordChangedBody(UB_ACCESS_401)).toBe(true);
    expect(isPasswordChangedBody({ data: { error: "password_changed" } })).toBe(false);
    expect(isPasswordChangedBody({ data: { error: "PASSWORD_CHANGED_X" } })).toBe(false);
    expect(isPasswordChangedBody({ data: { error: " PASSWORD_CHANGED" } })).toBe(false);
  });

  it("只有 401 才算", () => {
    expect(isPasswordChangedResponse(401, DAB_401)).toBe(true);
    expect(isPasswordChangedResponse(403, DAB_401)).toBe(false);
    expect(isPasswordChangedResponse(401, PLAIN_REVOKED_401)).toBe(false);
  });

  it("isPasswordChangedError 看错误对象的 reason 字段", () => {
    expect(isPasswordChangedError({ reason: "PASSWORD_CHANGED" })).toBe(true);
    expect(isPasswordChangedError({ reason: null })).toBe(false);
    expect(isPasswordChangedError(new Error("PASSWORD_CHANGED"))).toBe(false);
  });

  it("parseSessionEndReason 只认已登记的原因", () => {
    expect(parseSessionEndReason("password_changed")).toBe(SESSION_END_REASON.PASSWORD_CHANGED);
    expect(parseSessionEndReason("PASSWORD_CHANGED")).toBeUndefined();
    expect(parseSessionEndReason("logout")).toBeUndefined();
    expect(parseSessionEndReason(undefined)).toBeUndefined();
  });
});

describe("passwordChanged 上报", () => {
  let dispose: (() => void) | null = null;
  afterEach(() => {
    dispose?.();
    dispose = null;
  });

  it("命中上报一次并返回 true；未命中不上报", () => {
    const listener = vi.fn();
    dispose = onPasswordChangedDetected(listener);
    expect(reportIfPasswordChanged(401, UB_ACCESS_401)).toBe(true);
    expect(reportIfPasswordChanged(401, PLAIN_REVOKED_401)).toBe(false);
    expect(reportIfPasswordChanged(500, UB_ACCESS_401)).toBe(false);
    expect(listener).toHaveBeenCalledExactlyOnceWith(PASSWORD_CHANGED_SOURCE.HTTP);
  });

  it("Response 版本克隆读取，不消耗原响应体；非 JSON 与非 401 不上报", async () => {
    const listener = vi.fn();
    dispose = onPasswordChangedDetected(listener);
    const resp = jsonResponse(401, DAB_401);
    expect(await reportIfPasswordChangedResponse(resp)).toBe(true);
    expect(await resp.json()).toEqual(DAB_401);
    expect(await reportIfPasswordChangedResponse(new Response("<html>", { status: 401 }))).toBe(
      false,
    );
    expect(await reportIfPasswordChangedResponse(jsonResponse(200, DAB_401))).toBe(false);
    expect(listener).toHaveBeenCalledOnce();
  });

  it("注销后不再通知；旧注销函数不会误删新监听", () => {
    const first = vi.fn();
    const second = vi.fn();
    const disposeFirst = onPasswordChangedDetected(first);
    dispose = onPasswordChangedDetected(second);
    disposeFirst();
    reportIfPasswordChanged(401, UB_ACCESS_401);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    dispose();
    dispose = null;
    reportIfPasswordChanged(401, UB_ACCESS_401);
    expect(second).toHaveBeenCalledOnce();
  });
});
