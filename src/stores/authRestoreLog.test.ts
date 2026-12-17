import { describe, expect, it } from "vitest";
import { AUTH_RESTORE_STAGE, restoreFailureFields } from "./authRestoreLog";

describe("restoreFailureFields", () => {
  it("记阶段、错误码与类型名，不带 message", () => {
    const error = Object.assign(new Error("user alice@example.com token abc"), {
      name: "CommandError",
      code: "SCOPE_STALE",
    });
    const fields = restoreFailureFields(AUTH_RESTORE_STAGE.PROBE, error);
    expect(fields).toEqual({ stage: "probe", errorCode: "SCOPE_STALE", errorType: "CommandError" });
    expect(JSON.stringify(fields)).not.toContain("alice");
    expect(JSON.stringify(fields)).not.toContain("abc");
  });

  it("错误码或类型名格式不符时记占位值，不原样落日志", () => {
    const error = Object.assign(new Error("x"), { name: "alice@example.com", code: "alice" });
    expect(restoreFailureFields(AUTH_RESTORE_STAGE.PERSIST, error)).toEqual({
      stage: "persist_session",
      errorCode: "unknown",
      errorType: "unknown",
    });
  });

  it("没有错误码的普通错误与非 Error 抛出值", () => {
    const plain = restoreFailureFields(AUTH_RESTORE_STAGE.SWITCH_COMPANY, new TypeError("boom"));
    expect(plain).toEqual({ stage: "switch_company", errorCode: "none", errorType: "TypeError" });
    expect(restoreFailureFields(AUTH_RESTORE_STAGE.LOAD_SESSION, "secret-token")).toEqual({
      stage: "load_session",
      errorCode: "none",
      errorType: "string",
    });
    expect(restoreFailureFields(AUTH_RESTORE_STAGE.LOAD_SESSION, null).errorType).toBe("object");
  });
});
