// @vitest-environment jsdom
/** 宿主 AI 运行时失败交给插件前的本地化：智能应用控制拒装给出用户语言的说明，其余原样透传。 */
import { beforeAll, describe, expect, it } from "vitest";
import { i18n, initI18n } from "../../i18n";
import { CommandError } from "../../platform/invoke";
import { SAC_ERROR } from "../../platform/sacErrorCodes";
import { localizeRuntimeError } from "./runtimeErrors";

const KEY = "workspace:pluginWorkspace.aiRuntime.sacInstallBlocked";

function hostError(code: string, message = "host detail"): CommandError {
  return new CommandError({ code, message, retryable: false });
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("localizeRuntimeError", () => {
  it("turns the SAC install refusal into the user's language", () => {
    const zh = localizeRuntimeError(hostError(SAC_ERROR.RUNTIME_INSTALL_BLOCKED));
    expect(zh).toMatchObject({ code: SAC_ERROR.RUNTIME_INSTALL_BLOCKED, message: i18n.t(KEY) });
    expect((zh as Error).message).toContain("智能应用控制");
    expect((zh as Error).message).toContain("不要");
  });

  it("passes other errors through untouched", () => {
    const other = hostError("AI_RUNTIME_FAILED");
    expect(localizeRuntimeError(other)).toBe(other);
    const plain = new Error("boom");
    expect(localizeRuntimeError(plain)).toBe(plain);
  });
});
