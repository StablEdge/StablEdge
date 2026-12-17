import { describe, expect, it } from "vitest";
import { CommandError } from "../../../platform/invoke";
import { taskActionErrorText } from "./taskActionError";
import { SHARE_TASK_CODE_NAME } from "./taskCodes";

function commandError(code: string, message = "boom"): CommandError {
  return new CommandError({ code, message, retryable: false });
}

describe("taskActionErrorText", () => {
  it("派任务码走 issues.colleague.error.*（5638 = SHARE_TASK_STATE_INVALID）", () => {
    expect(taskActionErrorText(commandError(SHARE_TASK_CODE_NAME.TASK_STATE_INVALID)).key).toBe(
      "issues.colleague.error.SHARE_TASK_STATE_INVALID",
    );
  });

  it("任务域码走 issues.error.*，不套「没能派给同事」的派出失败文案", () => {
    const key = taskActionErrorText(commandError("ISSUE_COLLEAGUE_IN_FLIGHT")).key;
    expect(key).toBe("issues.error.ISSUE_COLLEAGUE_IN_FLIGHT");
    expect(key).not.toContain("dispatchFailed");
  });

  // 认同事分享通用码（shares 码）的用例见 taskActionError.share.test.ts。

  it("不认识的错误兜底为 generic 并带原因", () => {
    expect(taskActionErrorText(new Error("网络断了"))).toEqual({
      key: "issues.error.generic",
      detail: "网络断了",
    });
  });
});
