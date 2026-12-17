import { describe, expect, it } from "vitest";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { pluginErrorMessage } from "./pluginError";

const t = (key: string) => key;

describe("pluginErrorMessage", () => {
  it("maps structured install errors to localized keys", () => {
    const error = new CommandError({
      code: ERROR_CODE.PLUGIN_FILE_HASH_MISMATCH,
      message: "payload/ui/app.js",
      retryable: false,
    });

    expect(pluginErrorMessage(error, t)).toContain("plugins.error.fileHashMismatch");
    expect(pluginErrorMessage(error, t)).toContain("payload/ui/app.js");
  });

  // 11-23：清单没写本机系统时拒装，原先落到通用「操作失败」文案。
  it("maps unsupported platform to its own localized key", () => {
    const error = new CommandError({
      code: ERROR_CODE.PLUGIN_PLATFORM_UNSUPPORTED,
      message: "plugin platform is unsupported",
      retryable: false,
    });

    expect(pluginErrorMessage(error, t)).toContain("plugins.error.platformUnsupported");
  });

  it("falls back for unknown failures", () => {
    expect(pluginErrorMessage(new Error("raw failure"), t)).toBe("plugins.error.generic");
  });
});
