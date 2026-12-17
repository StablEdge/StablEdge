import { describe, expect, it } from "vitest";
import type { CapabilityRef } from "../../../../entities/chat";
import { capabilityKey } from "../ref/capabilityRef";
import type { CapabilityLookup } from "../catalog/capabilitySnapshotStore";
import type { CapabilityItem } from "../catalog/capabilitySources";
import { capabilityStatusOf } from "./capabilityStatus";
import {
  CAPABILITY_NOTICE,
  CAPABILITY_REASON,
  type CapabilityNotice,
  type CapabilityReason,
} from "../ref/constants";

const PLUGIN: CapabilityRef = { kind: "plugin", title: "PPT", target: "demo.ppt" };
const SERVER: CapabilityRef = { kind: "mcp_server", title: "github", target: "github" };
const TOOL: CapabilityRef = {
  kind: "mcp_tool",
  title: "Create issue",
  target: "mcp__github__create_issue",
};
const CLI: CapabilityRef = { kind: "cli", title: "gh", target: "gh" };

function item(
  ref: CapabilityRef,
  reason: CapabilityReason | null = null,
  notice: CapabilityNotice | null = null,
): CapabilityItem {
  const serverId = ref.kind === "mcp_server" || ref.kind === "mcp_tool" ? "srv-1" : undefined;
  return { ref, description: "", reason, notice, serverId };
}

function lookup(items: CapabilityItem[], tools?: CapabilityItem[]): CapabilityLookup {
  return {
    ready: true,
    items: new Map(items.map((entry) => [capabilityKey(entry.ref), entry])),
    toolsByServer: tools ? { "srv-1": tools } : {},
    sources: { plugins: [], servers: [], cli: [] },
  };
}

describe("capabilityStatusOf", () => {
  it("快照没读过时一律按可用，不误报已移除", () => {
    const empty = { ...lookup([]), ready: false };
    expect(capabilityStatusOf(PLUGIN, empty, null).level).toBe("ok");
  });

  it("本机找不到 → 已移除（circle-alert）", () => {
    const status = capabilityStatusOf(PLUGIN, lookup([]), null);
    expect(status).toMatchObject({ level: "off", reason: CAPABILITY_REASON.REMOVED });
    expect(status.icon).toBe("circleAlert");
  });

  it("输入框档位不给本地能力时，MCP / CLI 被模式拦下；插件不受影响；气泡不按模式判", () => {
    const all = lookup([item(PLUGIN), item(SERVER), item(CLI)]);
    expect(capabilityStatusOf(CLI, all, false).reason).toBe(CAPABILITY_REASON.MODE_BLOCKED);
    expect(capabilityStatusOf(SERVER, all, false).reason).toBe(CAPABILITY_REASON.MODE_BLOCKED);
    expect(capabilityStatusOf(PLUGIN, all, false).level).toBe("ok");
    expect(capabilityStatusOf(CLI, all, null).level).toBe("ok");
  });

  it("MCP 服务停用是 triangle-alert，插件 / CLI 停用是 circle-alert", () => {
    const all = lookup([
      item(SERVER, CAPABILITY_REASON.MCP_DISABLED),
      item(CLI, CAPABILITY_REASON.CLI_NOT_FOUND),
    ]);
    expect(capabilityStatusOf(SERVER, all, true)).toMatchObject({
      level: "off",
      icon: "triangleAlert",
    });
    expect(capabilityStatusOf(CLI, all, true)).toMatchObject({ level: "off", icon: "circleAlert" });
  });

  it("服务故障 / 重连中是提醒（unplug）；CLI 按需下载只是提示，仍算可用", () => {
    const all = lookup([
      item(SERVER, null, CAPABILITY_NOTICE.MCP_BACKOFF),
      item(CLI, null, CAPABILITY_NOTICE.CLI_ON_DEMAND),
    ]);
    expect(capabilityStatusOf(SERVER, all, true)).toMatchObject({ level: "warn", icon: "unplug" });
    expect(capabilityStatusOf(CLI, all, true)).toMatchObject({
      level: "ok",
      icon: null,
      notice: CAPABILITY_NOTICE.CLI_ON_DEMAND,
    });
  });

  it("MCP 工具跟随所属服务；工具本身被关时单独标；工具列表里没有了是已移除", () => {
    const disabledServer = lookup([item(SERVER, CAPABILITY_REASON.MCP_UNTRUSTED)]);
    expect(capabilityStatusOf(TOOL, disabledServer, true)).toMatchObject({
      level: "off",
      reason: CAPABILITY_REASON.MCP_UNTRUSTED,
      icon: "triangleAlert",
    });
    const offTool = lookup([item(SERVER)], [item(TOOL, CAPABILITY_REASON.TOOL_DISABLED)]);
    expect(capabilityStatusOf(TOOL, offTool, true)).toMatchObject({
      reason: CAPABILITY_REASON.TOOL_DISABLED,
      icon: "circleAlert",
    });
    expect(capabilityStatusOf(TOOL, lookup([item(SERVER)], []), true).reason).toBe(
      CAPABILITY_REASON.REMOVED,
    );
    // 工具还没加载时先按服务画。
    expect(capabilityStatusOf(TOOL, lookup([item(SERVER)]), true).level).toBe("ok");
  });
});
