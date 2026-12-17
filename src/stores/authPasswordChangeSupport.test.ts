// 改密失败文案：只按错误码映射本地文案，后端 / 宿主 / 异常的原文（可能是英文）不上界面。
import { beforeAll, describe, expect, it } from "vitest";
import { UserBackendError } from "../api/auth/userBackendError";
import { initI18n } from "../i18n";
import { CommandError } from "../platform/invoke";
import {
  CHANGE_PASSWORD_UNKNOWN_DETAIL,
  changePasswordErrorMessage,
} from "./authPasswordChangeSupport";

const RAW_ENGLISH = "User not found: 6f1c internal detail";

describe("changePasswordErrorMessage", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("未单独映射的后端错误：括号里是业务码，不带后端原文", () => {
    const text = changePasswordErrorMessage(new UserBackendError(4404, 404, RAW_ENGLISH));
    expect(text).toContain("4404");
    expect(text).not.toContain(RAW_ENGLISH);
  });

  it("宿主命令错误：括号里是命令错误码，不带原文", () => {
    const error = new CommandError({
      code: "AUTH_RELAY_FAILED",
      message: RAW_ENGLISH,
      retryable: false,
    });
    const text = changePasswordErrorMessage(error);
    expect(text).toContain("AUTH_RELAY_FAILED");
    expect(text).not.toContain(RAW_ENGLISH);
  });

  it("来源不明的异常只放占位码", () => {
    const text = changePasswordErrorMessage(new Error(RAW_ENGLISH));
    expect(text).toContain(CHANGE_PASSWORD_UNKNOWN_DETAIL);
    expect(text).not.toContain(RAW_ENGLISH);
  });

  it("旧密码错、缺字段、网络失败仍各有本地文案", () => {
    expect(changePasswordErrorMessage(new UserBackendError(4201, 401, RAW_ENGLISH))).toBe(
      "当前密码不正确，请重新输入。",
    );
    expect(changePasswordErrorMessage(new UserBackendError(4209, 400, RAW_ENGLISH))).toBe(
      "请填写当前密码和新密码。",
    );
    expect(changePasswordErrorMessage(new UserBackendError(0, 0, RAW_ENGLISH))).toBe(
      "无法连接服务器，请检查网络后重试。",
    );
  });
});
