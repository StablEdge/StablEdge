import { describe, expect, it } from "vitest";
import { resolveGlobalFolderGate } from "./globalFolderGate";

describe("resolveGlobalFolderGate", () => {
  it("后台刷新时保留已配置主界面，避免卸载重挂循环", () => {
    expect(resolveGlobalFolderGate({ projects_home_configured: true }, true, null)).toBe("ready");
  });

  it("仅在首次尚无状态时显示加载或错误页", () => {
    expect(resolveGlobalFolderGate(null, true, null)).toBe("loading");
    expect(resolveGlobalFolderGate(null, false, "failed")).toBe("error");
  });

  it("未确认目录时进入不可跳过的配置页", () => {
    expect(resolveGlobalFolderGate({ projects_home_configured: false }, false, null)).toBe("setup");
  });

  it("已配置的外置目录离线时进入恢复页", () => {
    expect(
      resolveGlobalFolderGate(
        {
          projects_home_configured: true,
          projects_home_availability: "unavailable",
        },
        false,
        null,
      ),
    ).toBe("setup");
  });
});
