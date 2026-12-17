import { describe, expect, it } from "vitest";
import type { CapabilityItem } from "../catalog/capabilitySources";
import { pluginAccessOf, type PluginAccessState } from "./usePluginAccess";

const item = (target: string, pluginAccess?: CapabilityItem["pluginAccess"]): CapabilityItem => ({
  ref: { kind: "plugin", title: target, target },
  description: "",
  reason: null,
  notice: null,
  pluginAccess,
});

const STATE: PluginAccessState = {
  modes: { "demo.res": "resident" },
  activated: ["demo.lit"],
  openedIds: new Set(["demo.wsopen"]),
};

describe("pluginAccessOf（悬停卡「接入方式」与菜单同一口径）", () => {
  it("对话插件：常驻 / 按需 / 按需且本对话已接入", () => {
    expect(pluginAccessOf(item("demo.res", "conversation"), STATE)).toBe("resident");
    expect(pluginAccessOf(item("demo.lazy", "conversation"), STATE)).toBe("onDemand");
    expect(pluginAccessOf(item("demo.lit", "conversation"), STATE)).toBe("onDemandActive");
  });

  it("工作区插件：工作区 / 本对话已打开；常驻设置不影响工作区插件", () => {
    expect(pluginAccessOf(item("demo.ws", "workspace"), STATE)).toBe("workspace");
    expect(pluginAccessOf(item("demo.wsopen", "workspace"), STATE)).toBe("workspaceOpened");
    const resident = { ...STATE, modes: { "demo.ws": "resident" as const } };
    expect(pluginAccessOf(item("demo.ws", "workspace"), resident)).toBe("workspace");
  });

  it("外置窗口插件：主窗口开着算本对话已打开，与工作区会话无关", () => {
    const windowItem = (target: string): CapabilityItem => ({
      ...item(target, "workspace"),
      workspace: {
        pluginId: target,
        launchWindowId: "float",
      } as unknown as CapabilityItem["workspace"],
    });
    const openWindows = [
      {
        window_handle: "handle-1",
        plugin_id: "demo.float",
        window_id: "float",
        title: "Float",
        taskbar: true,
        always_on_top: false,
      },
    ];
    const state = { ...STATE, openedIds: new Set(["demo.closed"]), openWindows };
    expect(pluginAccessOf(windowItem("demo.float"), state)).toBe("workspaceOpened");
    expect(pluginAccessOf(windowItem("demo.closed"), state)).toBe("workspace");
    expect(pluginAccessOf(windowItem("demo.float"), STATE)).toBe("workspace");
  });

  it("不是插件条目、或找不到条目时没有这一行", () => {
    expect(pluginAccessOf(null, STATE)).toBeNull();
    expect(pluginAccessOf(item("gh"), STATE)).toBeNull();
  });
});
