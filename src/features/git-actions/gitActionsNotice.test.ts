import { describe, expect, it } from "vitest";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { errorNotice, needsAccount, notice } from "./gitActionsNotice";

const failure = (code: string) =>
  errorNotice(new CommandError({ code, message: "detail", retryable: false }));

describe("needsAccount：哪些提示旁边给「连接账号」", () => {
  it("缺代码托管账号、令牌失效给；别的失败不给", () => {
    expect(needsAccount(failure(ERROR_CODE.FORGE_ACCOUNT_REQUIRED))).toBe(true);
    expect(needsAccount(failure(ERROR_CODE.FORGE_TOKEN_INVALID))).toBe(true);
    expect(needsAccount(failure("SOMETHING_ELSE"))).toBe(false);
    expect(needsAccount(errorNotice(new Error("x")))).toBe(false);
  });

  it("只看失败提示：成功、普通提示即使 key 相同也不给", () => {
    const key = failure(ERROR_CODE.FORGE_ACCOUNT_REQUIRED).key;
    expect(needsAccount(notice("info", key))).toBe(false);
    expect(needsAccount(notice("success", key))).toBe(false);
  });
});
