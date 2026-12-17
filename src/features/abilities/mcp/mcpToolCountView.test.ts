import { describe, expect, it } from "vitest";
import { summary } from "./__fixtures__/mcpFixtures";
import {
  hasToolSnapshot,
  mcpToolCountView,
  shouldWarmUp,
  TOOL_COUNT_VIEW,
} from "./mcpToolCountView";

const SYNCED_HINT = "2025-11-25";
const unsynced = { toolCount: 0, protocolHint: null } as const;

describe("mcpToolCountView", () => {
  it("启动中：不管有没有快照都显示正在连接", () => {
    expect(mcpToolCountView(summary({ status: "starting", ...unsynced }), false)).toBe(
      TOOL_COUNT_VIEW.CONNECTING,
    );
    expect(mcpToolCountView(summary({ status: "starting" }), false)).toBe(
      TOOL_COUNT_VIEW.CONNECTING,
    );
  });

  it("预热中：本页刚启用、预热未返回时显示正在连接", () => {
    expect(mcpToolCountView(summary({ status: "idle", ...unsynced }), true)).toBe(
      TOOL_COUNT_VIEW.CONNECTING,
    );
  });

  it("空闲且从没同步过：显示尚未获取，而不是 0 个工具", () => {
    expect(mcpToolCountView(summary({ status: "idle", ...unsynced }), false)).toBe(
      TOOL_COUNT_VIEW.NOT_FETCHED,
    );
  });

  it("需要登录且从没同步过：同样显示尚未获取；同步过的照常显示工具数", () => {
    expect(mcpToolCountView(summary({ status: "needs_auth", ...unsynced }), false)).toBe(
      TOOL_COUNT_VIEW.NOT_FETCHED,
    );
    expect(mcpToolCountView(summary({ status: "needs_auth" }), false)).toBe(TOOL_COUNT_VIEW.COUNT);
  });

  it("同步过、确实没有工具，以及非空闲状态：照常显示工具数", () => {
    const syncedEmpty = summary({ status: "idle", toolCount: 0, protocolHint: SYNCED_HINT });
    expect(mcpToolCountView(syncedEmpty, false)).toBe(TOOL_COUNT_VIEW.COUNT);
    expect(mcpToolCountView(summary({ status: "faulted", ...unsynced }), false)).toBe(
      TOOL_COUNT_VIEW.COUNT,
    );
    expect(mcpToolCountView(summary({ status: "disabled", ...unsynced }), false)).toBe(
      TOOL_COUNT_VIEW.COUNT,
    );
    expect(mcpToolCountView(summary(), false)).toBe(TOOL_COUNT_VIEW.COUNT);
  });
});

describe("shouldWarmUp", () => {
  it("从没同步过且没在启动：预热", () => {
    expect(shouldWarmUp(summary({ status: "idle", ...unsynced }), false)).toBe(true);
    expect(shouldWarmUp(summary({ status: "disabled", ...unsynced }), false)).toBe(true);
    expect(shouldWarmUp(undefined, false)).toBe(true);
  });

  it("已在预热、正在启动或已有快照：跳过", () => {
    expect(shouldWarmUp(summary({ status: "idle", ...unsynced }), true)).toBe(false);
    expect(shouldWarmUp(summary({ status: "starting", ...unsynced }), false)).toBe(false);
    expect(shouldWarmUp(summary({ status: "idle" }), false)).toBe(false);
    const syncedEmpty = summary({ status: "idle", toolCount: 0, protocolHint: SYNCED_HINT });
    expect(hasToolSnapshot(syncedEmpty)).toBe(true);
    expect(shouldWarmUp(syncedEmpty, false)).toBe(false);
  });
});
