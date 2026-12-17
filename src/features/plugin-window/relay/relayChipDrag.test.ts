// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_WORKSPACE_METHOD } from "../../../generated/pluginWorkspaceProtocol";
import {
  defaultPluginSurfaceMethodRouter,
  hasPluginSurfaceMethodHandler,
  isPluginSurfaceRoutedMethod,
  type PluginSurfaceRequest,
} from "../../plugin-workspace/surface";
import type { ChipDragShellDeps } from "../chipDrag/chipDragController";
import { CHIP_DRAG_REASON, PLUGIN_CHIP_DRAG_METHOD } from "../chipDrag/constants";
import { installShellChipDragRelay } from "./relayChipDrag";

const INSTANCE = "window-instance";

function request(params: Record<string, unknown>): PluginSurfaceRequest {
  return {
    envelope: {
      protocol_version: "1.0",
      instance_id: INSTANCE,
      nonce: "n",
      request_id: `r-${Math.random()}`,
      method: PLUGIN_CHIP_DRAG_METHOD,
      params,
    },
    context: {
      pluginId: "com.example.notes",
      workspaceId: "main",
      instanceId: INSTANCE,
      surfaceKind: "window",
    },
  } as PluginSurfaceRequest;
}

function deps(): ChipDragShellDeps {
  return {
    relay: vi.fn<ChipDragShellDeps["relay"]>(async () => ({})),
    poll: vi.fn<ChipDragShellDeps["poll"]>(async () => ({
      over_self: null,
      over_main: false,
      primary_down: true,
      escape_down: false,
    })),
    signal: vi.fn<ChipDragShellDeps["signal"]>(async () => ({ delivered: true, inserted: false })),
    // 失焦判定立即执行；轮询循环不再往下排。
    schedule: (task, delayMs) => {
      if (delayMs === 0) task();
      return () => undefined;
    },
    preview: { show: vi.fn(), moveTo: vi.fn(), hide: vi.fn() },
  };
}

/** 经壳页真实使用的默认 surface router 派发（与插件 iframe 发来的请求同一条路）。 */
function dispatch(params: Record<string, unknown>): Promise<unknown> {
  return defaultPluginSurfaceMethodRouter(request(params));
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * 发 start 并等中继跑完。start 的回包挂到拖拽结束才给，所以包一层返回，免得 `await` 把它一起等掉。
 */
async function start(): Promise<{ started: Promise<unknown> }> {
  const started = dispatch({ phase: "start", drag_id: "d1", chip: "c" });
  await flush();
  return { started };
}

const disposers: Array<() => void> = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  vi.restoreAllMocks();
});

describe("installShellChipDragRelay", () => {
  it("uses the registry method, which the surface router routes", () => {
    expect(PLUGIN_CHIP_DRAG_METHOD).toBe(PLUGIN_WORKSPACE_METHOD.CHAT_CHIP_DRAG);
    expect(isPluginSurfaceRoutedMethod(PLUGIN_CHIP_DRAG_METHOD)).toBe(true);
  });

  it("rejects chat.chip_drag on the shell until the relay is installed", async () => {
    expect(hasPluginSurfaceMethodHandler(PLUGIN_CHIP_DRAG_METHOD)).toBe(false);
    await expect(dispatch({ phase: "start", drag_id: "d1" })).rejects.toMatchObject({
      code: "PLUGIN_WORKSPACE_INVALID_REQUEST",
    });
  });

  it("forwards start and end through the window relay", async () => {
    const d = deps();
    vi.mocked(d.relay).mockImplementation(async (params) =>
      params.phase === "end" ? { inserted: true } : {},
    );
    disposers.push(installShellChipDragRelay(INSTANCE, d));
    expect(hasPluginSurfaceMethodHandler(PLUGIN_CHIP_DRAG_METHOD)).toBe(true);
    const { started } = await start();
    expect(d.relay).toHaveBeenCalledWith({ phase: "start", drag_id: "d1", chip: "c" });
    await expect(dispatch({ phase: "end", drag_id: "d1" })).resolves.toEqual({ inserted: true });
    expect(d.relay).toHaveBeenLastCalledWith({ phase: "end", drag_id: "d1" });
    expect(d.signal).not.toHaveBeenCalled();
    // 与主窗口内拖拽一样：start 在拖拽结束时才完成，带最终是否放入。
    await expect(started).resolves.toEqual({ inserted: true });
  });

  it("blur cancels only when focus really left the window (not into the plugin iframe)", async () => {
    const d = deps();
    disposers.push(installShellChipDragRelay(INSTANCE, d));
    const focus = vi.spyOn(document, "hasFocus");
    const { started } = await start();

    focus.mockReturnValue(true);
    window.dispatchEvent(new Event("blur"));
    expect(d.signal).not.toHaveBeenCalled();

    focus.mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
    expect(d.signal).toHaveBeenCalledWith(
      expect.objectContaining({
        instance_id: INSTANCE,
        drag_id: "d1",
        signal: "cancel",
        reason: CHIP_DRAG_REASON.BLUR,
      }),
    );
    await expect(started).resolves.toEqual({ inserted: false });
  });

  it("dispose cancels an active drag and unregisters the handler", async () => {
    const d = deps();
    const dispose = installShellChipDragRelay(INSTANCE, d);
    const { started } = await start();
    dispose();
    await expect(started).resolves.toEqual({ inserted: false });
    expect(hasPluginSurfaceMethodHandler(PLUGIN_CHIP_DRAG_METHOD)).toBe(false);
    expect(d.signal).toHaveBeenCalledWith(
      expect.objectContaining({ reason: CHIP_DRAG_REASON.UNMOUNT }),
    );
  });
});
