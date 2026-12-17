import { beforeEach, describe, expect, it, vi } from "vitest";

const logger = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }));
vi.mock("../../../platform/log", () => ({ logger }));

import { CommandError } from "../../../platform/invoke";
import { DISPATCH_FAILED_I18N_KEY, DISPATCH_FAILED_LOG_MESSAGE } from "./constants";
import { dispatchErrorKey, logDispatchFailure, scrubDispatchDetail } from "./dispatchError";
import { SHARE_TASK_CODE_NAME } from "./taskCodes";

function commandError(code: string, message = "boom"): CommandError {
  return new CommandError({ code, message, retryable: false });
}

const HEX_ID = "0123456789abcdef0123456789abcdef";
const UUID_ID = "01234567-89ab-cdef-0123-456789abcdef";

// 靠同事分享错误码保留具体原因的用例（needsOtherColleague、5628 / 5620）见 dispatchError.share.test.ts。

describe("dispatchErrorKey（Q266）", () => {
  it.each([
    "SHARE_CONTENT_INVALID",
    SHARE_TASK_CODE_NAME.TASK_STATE_INVALID,
    SHARE_TASK_CODE_NAME.TASK_ACTOR_FORBIDDEN,
    SHARE_TASK_CODE_NAME.TASK_UNSUPPORTED,
    "SHARE_RATE_LIMITED",
    "SHARE_CLIENT_UNAVAILABLE",
    "ISSUE_COLLEAGUE_DISABLED",
  ])("%s 统一成「请点重试」", (code) => {
    expect(dispatchErrorKey(commandError(code))).toBe(DISPATCH_FAILED_I18N_KEY.retry);
  });

  it("IN_FLIGHT 不带 share_uuid（上次派出还没收尾 / 正在派）：仍是「请点重试」", () => {
    expect(dispatchErrorKey(commandError("ISSUE_COLLEAGUE_IN_FLIGHT"))).toBe(
      DISPATCH_FAILED_I18N_KEY.retry,
    );
  });

  it("IN_FLIGHT 带 share_uuid（已经派给同事、还在途）：提示先撤回，不叫重试", () => {
    const error = new CommandError({
      code: "ISSUE_COLLEAGUE_IN_FLIGHT",
      message: "这条任务还有在途的派任务，先取消它",
      retryable: false,
      details: { key: UUID_ID },
    });
    expect(dispatchErrorKey(error)).toBe(DISPATCH_FAILED_I18N_KEY.alreadyAssigned);
    // 列表行内的兜底换成 reselect 也不影响「已派出」。
    expect(dispatchErrorKey(error, DISPATCH_FAILED_I18N_KEY.reselect)).toBe(
      DISPATCH_FAILED_I18N_KEY.alreadyAssigned,
    );
  });

  it("IN_FLIGHT 的 key 为空串按进行中处理", () => {
    const error = new CommandError({
      code: "ISSUE_COLLEAGUE_IN_FLIGHT",
      message: "x",
      retryable: false,
      details: { key: "" },
    });
    expect(dispatchErrorKey(error)).toBe(DISPATCH_FAILED_I18N_KEY.retry);
    expect(dispatchErrorKey(error, DISPATCH_FAILED_I18N_KEY.reselect)).toBe(
      DISPATCH_FAILED_I18N_KEY.reselect,
    );
  });

  it("网络等不认识的错误也统一", () => {
    expect(dispatchErrorKey(new Error("网络断了"))).toBe(DISPATCH_FAILED_I18N_KEY.retry);
  });
});

describe("派出失败的日志", () => {
  beforeEach(() => logger.warn.mockReset());

  it("派发编号、UUID、旧版 req_ 编号都不进日志", () => {
    const scrubbed = scrubDispatchDetail(
      `request_id ${HEX_ID} share ${UUID_ID} legacy req_abc-123 rejected`,
    );
    expect(scrubbed).not.toContain(HEX_ID);
    expect(scrubbed).not.toContain(UUID_ID);
    expect(scrubbed).not.toContain("req_abc");
    expect(scrubbed).toContain("rejected");
  });

  it("记下错误码与去掉编号的原因", () => {
    logDispatchFailure(commandError("SHARE_CONTENT_INVALID", `bad request_id ${HEX_ID}`));
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [message, payload] = logger.warn.mock.calls[0] as [string, Record<string, unknown>];
    expect(message).toBe(DISPATCH_FAILED_LOG_MESSAGE);
    expect(payload.code).toBe("SHARE_CONTENT_INVALID");
    expect(String(payload.detail)).not.toContain(HEX_ID);
  });
});
