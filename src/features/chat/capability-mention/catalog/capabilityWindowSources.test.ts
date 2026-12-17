/**
 * 外置窗口插件在能力目录里的条目（从 `capabilitySources.test.ts` 拆出）：
 * active 只看主窗口此刻是否开着，与本对话是否打开过工作区无关。
 */
import { describe, expect, it } from "vitest";
import type { PluginRecord } from "../../../../generated/commands";
import { needsWorkspaceOpen, pluginItems } from "./capabilityPluginSources";

function plugin(
  id: string,
  status: string,
  manifest: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): PluginRecord {
  return {
    plugin_id: id,
    status,
    manifest: { name: id, version: "1.0.0", workers: [{ id: "w" }], ...manifest },
    ...extra,
  } as unknown as PluginRecord;
}

const WS_GRANT = {
  workspace_permissions: [{ workspace_id: "main", permission: "ui.workspace", granted: true }],
};
const NONE: ReadonlySet<string> = new Set();

describe("capability sources: window launch plugins", () => {
  it("外置窗口插件：active = 主窗口开着，与本对话是否打开过工作区无关", () => {
    const windowManifest = {
      contributions: {
        workspaces: [{ id: "main", title: "Main" }],
        windows: [{ id: "float", title: "Float", workspace: "main" }],
      },
    };
    const records = [
      plugin("demo.float", "enabled", windowManifest, WS_GRANT),
      plugin("demo.closed", "enabled", windowManifest, WS_GRANT),
    ];
    const floatWindow = {
      window_handle: "handle-1",
      plugin_id: "demo.float",
      window_id: "float",
      title: "Float",
      taskbar: true,
      always_on_top: false,
    };
    const items = pluginItems(records, {
      locale: "zh-CN",
      activeIds: NONE,
      openedIds: new Set(["demo.closed"]),
      openWindows: [floatWindow],
    });
    expect(items.map((i) => [i.ref.target, i.active, i.workspace?.launchWindowId])).toEqual([
      ["demo.float", true, "float"],
      ["demo.closed", false, "float"],
    ]);
    expect(items.map(needsWorkspaceOpen)).toEqual([false, true]);

    const noWindows = pluginItems(records, { locale: "zh-CN", activeIds: NONE, openedIds: NONE });
    expect(noWindows.map((i) => i.active)).toEqual([false, false]);
  });
});
