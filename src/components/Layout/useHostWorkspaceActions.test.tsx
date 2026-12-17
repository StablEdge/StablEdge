import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const handlers = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
const warn = vi.hoisted(() => vi.fn());
const openPluginWindow = vi.hoisted(() => vi.fn());
const workspaceState = vi.hoisted(() => ({
  available: [] as unknown[],
  sessions: {},
  refresh: vi.fn(async () => {}),
  open: vi.fn(async () => "leaf"),
}));

vi.mock("../../platform/listen", () => ({
  listenHostEvent: (name: string, handler: (event: { payload: unknown }) => void) => {
    handlers.set(name, handler);
    return Promise.resolve(() => handlers.delete(name));
  },
}));
vi.mock("../../platform/log", () => ({ logger: { warn, info: vi.fn(), error: vi.fn() } }));
vi.mock("../../platform/pluginWindows", () => ({ openPluginWindow }));
vi.mock("../../features/plugin-workspace", () => ({
  emitPluginWorkspaceAgentEvent: vi.fn(),
  sendThreadKey: (threadId: string | null) => threadId ?? "draft",
  usePluginWorkspaceStore: { getState: () => workspaceState },
}));

import { EVENT } from "../../platform/events";
import {
  HOST_OPEN_LAUNCH_WINDOW_SKIPPED,
  useHostWorkspaceActions,
} from "./useHostWorkspaceActions";

function dispatchOpen(pluginId: string) {
  handlers.get(EVENT.HOST.PLUGIN_WORKSPACE_ACTION)?.({
    payload: {
      action: "open",
      plugin_id: pluginId,
      workspace_id: "main",
      placement: "replace_editor",
      thread_id: "t1",
    },
  });
}

describe("useHostWorkspaceActions · 非手势 open", () => {
  beforeEach(() => {
    warn.mockClear();
    workspaceState.open.mockClear();
    workspaceState.available = [
      { pluginId: "p.float", workspace: { id: "main" }, launchWindowId: "float_clock" },
      { pluginId: "p.panel", workspace: { id: "main" }, launchWindowId: null },
    ];
  });

  it("launch=window：不开窗、不开面板、不切页，只记日志", async () => {
    const showChat = vi.fn();
    renderHook(() => useHostWorkspaceActions(showChat));
    dispatchOpen("p.float");

    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        HOST_OPEN_LAUNCH_WINDOW_SKIPPED,
        expect.objectContaining({ pluginId: "p.float", windowId: "float_clock" }),
      ),
    );
    expect(workspaceState.open).not.toHaveBeenCalled();
    expect(openPluginWindow).not.toHaveBeenCalled();
    expect(showChat).not.toHaveBeenCalled();
  });

  it("普通工作区：照旧切回对话页并打开面板", async () => {
    const showChat = vi.fn();
    renderHook(() => useHostWorkspaceActions(showChat));
    dispatchOpen("p.panel");

    await waitFor(() => expect(workspaceState.open).toHaveBeenCalled());
    expect(showChat).toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});
