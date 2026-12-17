import { describe, expect, it, vi } from "vitest";
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import { PLUGIN_CHIP_DRAG_WINDOW_SIGNAL_KIND as KIND } from "../../../platform/pluginChipDrag";
import type { PluginChatChipDecl } from "../../chat/plugin-chip-drag/pluginChipPort";
import { CHIP_DRAG_ERROR, CHIP_DRAG_REASON, PLUGIN_CHIP_DRAG_METHOD } from "../chipDrag/constants";
import {
  createRelayChipDragHandler,
  dispatchChipDragWindowSignal,
  hostPoint,
  installRelayChipDragMain,
  windowDragKey,
  type RelayChipDragDeps,
} from "./relayChipDragHandler";
import { pluginWindowRelayHandler, type PluginWindowRelayContext } from "./relayHandlers";

const PLUGIN = "com.example.notes";
const INSTANCE = "window-instance";
const KEY = windowDragKey(INSTANCE, "d1");
const DECL: PluginChatChipDecl = {
  pluginId: PLUGIN,
  pluginName: "Notes",
  verified: true,
  chipId: "note",
  title: "Note",
  description: null,
  iconDataUrl: null,
  publisher: null,
  open: { kind: "none", id: null },
};
const CONTEXT = {
  pluginId: PLUGIN,
  workspaceId: "main",
  instanceId: INSTANCE,
  granted: [],
  userActivated: true,
  surfaceKind: "window",
} as unknown as PluginWindowRelayContext;

function deps(decl: PluginChatChipDecl | null = DECL) {
  return {
    findDecl: vi.fn<RelayChipDragDeps["findDecl"]>(async () => decl),
    begin: vi.fn<RelayChipDragDeps["begin"]>(),
    move: vi.fn<RelayChipDragDeps["move"]>(),
    end: vi.fn<RelayChipDragDeps["end"]>(() => ({ inserted: true })),
    cancel: vi.fn<RelayChipDragDeps["cancel"]>(),
    listen: vi.fn<RelayChipDragDeps["listen"]>(async () => () => undefined),
  };
}

describe("hostPoint", () => {
  it("accepts only finite numbers written by the host", () => {
    expect(hostPoint({ host_point: { x: 1.5, y: 2 } })).toEqual({ x: 1.5, y: 2 });
    expect(hostPoint({ host_point: null })).toBeNull();
    expect(hostPoint({})).toBeNull();
    expect(hostPoint({ host_point: { x: "1", y: 2 } })).toBeNull();
    expect(hostPoint({ host_point: { x: Number.NaN, y: 2 } })).toBeNull();
    // 插件自报的坐标不算。
    expect(hostPoint({ x: 3, y: 4 })).toBeNull();
  });
});

describe("createRelayChipDragHandler", () => {
  it("start looks up the declaration by host plugin id, begins a window session and returns decl", async () => {
    const d = deps();
    const handler = createRelayChipDragHandler(d);
    const params = {
      phase: "start",
      drag_id: "d1",
      chip: "note",
      label: "Today",
      files: ["a.md"],
      host_point: { x: 5, y: 6 },
    };
    await expect(handler(PLUGIN_CHIP_DRAG_METHOD, params, CONTEXT)).resolves.toEqual({
      decl: DECL,
    });
    expect(d.findDecl).toHaveBeenCalledWith(PLUGIN, "note");
    expect(d.begin).toHaveBeenCalledWith({
      dragId: KEY,
      draft: { pluginId: PLUGIN, chipId: "note", overrides: { label: "Today", files: ["a.md"] } },
      source: "window",
      // 已查到的声明一并交给会话，免得再查一次。
      decl: DECL,
    });
    expect(d.move).toHaveBeenCalledWith(KEY, { x: 5, y: 6 });
  });

  it("start of an undeclared chip is rejected with PLUGIN_CHAT_CHIP_NOT_DECLARED", async () => {
    const d = deps(null);
    const handler = createRelayChipDragHandler(d);
    await expect(
      handler(PLUGIN_CHIP_DRAG_METHOD, { phase: "start", drag_id: "d1", chip: "x" }, CONTEXT),
    ).rejects.toMatchObject({ code: CHIP_DRAG_ERROR.CHIP_NOT_DECLARED });
    expect(d.begin).not.toHaveBeenCalled();
  });

  it("end drops at the host point and returns the session result", async () => {
    const d = deps();
    const handler = createRelayChipDragHandler(d);
    const result = await handler(
      PLUGIN_CHIP_DRAG_METHOD,
      { phase: "end", drag_id: "d1", host_point: { x: 7, y: 8 } },
      CONTEXT,
    );
    expect(result).toEqual({ inserted: true });
    expect(d.end).toHaveBeenCalledWith(KEY, { x: 7, y: 8 });
  });

  it("end outside the main window passes a null point", async () => {
    const d = deps();
    await createRelayChipDragHandler(d)(
      PLUGIN_CHIP_DRAG_METHOD,
      { phase: "end", drag_id: "d1", host_point: null },
      CONTEXT,
    );
    expect(d.end).toHaveBeenCalledWith(KEY, null);
  });

  it("host release over the composer inserts the draft saved at start, once", async () => {
    // 假会话：只在落点落在输入框矩形里、且有 start 存下的草稿时插入；结束后会话即清掉。
    const composer = { left: 0, top: 400, right: 600, bottom: 480 };
    const drafts = new Map<string, unknown>();
    const inserted: unknown[] = [];
    const d = deps();
    d.begin.mockImplementation((input) => void drafts.set(input.dragId, input.draft));
    d.end.mockImplementation((key, point) => {
      const draft = drafts.get(key);
      drafts.delete(key);
      const over =
        point !== null &&
        point.x >= composer.left &&
        point.x <= composer.right &&
        point.y >= composer.top &&
        point.y <= composer.bottom;
      if (!draft || !over) return { inserted: false };
      inserted.push(draft);
      return { inserted: true };
    });
    const handler = createRelayChipDragHandler(d);
    await handler(
      PLUGIN_CHIP_DRAG_METHOD,
      { phase: "start", drag_id: "d1", chip: "note" },
      CONTEXT,
    );
    // 宿主 `deliver_chip_drop` 代发的 end 只带 phase / drag_id / host_point，不带草稿。
    const drop = { phase: "end", drag_id: "d1", host_point: { x: 30, y: 440 } };
    await expect(handler(PLUGIN_CHIP_DRAG_METHOD, drop, CONTEXT)).resolves.toEqual({
      inserted: true,
    });
    expect(inserted).toEqual([{ pluginId: PLUGIN, chipId: "note", overrides: {} }]);
    // 同一个拖拽再来一条 end 不会再插。
    await expect(handler(PLUGIN_CHIP_DRAG_METHOD, drop, CONTEXT)).resolves.toEqual({
      inserted: false,
    });
    expect(inserted).toHaveLength(1);

    await handler(
      PLUGIN_CHIP_DRAG_METHOD,
      { phase: "start", drag_id: "d2", chip: "note" },
      CONTEXT,
    );
    const outside = { phase: "end", drag_id: "d2", host_point: { x: 30, y: 100 } };
    await expect(handler(PLUGIN_CHIP_DRAG_METHOD, outside, CONTEXT)).resolves.toEqual({
      inserted: false,
    });
    expect(inserted).toHaveLength(1);
  });

  it("missing drag_id / chip or an unknown phase is an invalid request", async () => {
    const handler = createRelayChipDragHandler(deps());
    const invalid = { code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST };
    await expect(handler(PLUGIN_CHIP_DRAG_METHOD, { phase: "end" }, CONTEXT)).rejects.toMatchObject(
      invalid,
    );
    await expect(
      handler(PLUGIN_CHIP_DRAG_METHOD, { phase: "start", drag_id: "d1" }, CONTEXT),
    ).rejects.toMatchObject(invalid);
    await expect(
      handler(PLUGIN_CHIP_DRAG_METHOD, { phase: "move", drag_id: "d1" }, CONTEXT),
    ).rejects.toMatchObject(invalid);
  });
});

describe("dispatchChipDragWindowSignal", () => {
  const base = { drag_id: "d1", instance_id: INSTANCE, plugin_id: PLUGIN };

  it("routes move / cancel to the session under the window key", () => {
    const d = deps();
    dispatchChipDragWindowSignal({ ...base, kind: KIND.MOVE, point: { x: 1, y: 2 } }, d);
    dispatchChipDragWindowSignal({ ...base, kind: KIND.MOVE }, d);
    dispatchChipDragWindowSignal({ ...base, kind: KIND.CANCEL, reason: "released_outside" }, d);
    dispatchChipDragWindowSignal({ ...base, kind: KIND.CANCEL }, d);
    expect(d.move).toHaveBeenNthCalledWith(1, KEY, { x: 1, y: 2 });
    expect(d.move).toHaveBeenNthCalledWith(2, KEY, null);
    expect(d.cancel).toHaveBeenNthCalledWith(1, KEY, "released_outside");
    expect(d.cancel).toHaveBeenNthCalledWith(2, KEY, CHIP_DRAG_REASON.PLUGIN);
    expect(Object.values(KIND)).toEqual([KIND.MOVE, KIND.CANCEL]);
  });

  it("window keys never collide with another window's drag id", () => {
    expect(windowDragKey("a", "d1")).not.toBe(windowDragKey("b", "d1"));
  });
});

describe("installRelayChipDragMain", () => {
  it("registers the relay handler and the host signal listener; dispose removes both", async () => {
    const off = vi.fn();
    const d = deps();
    d.listen.mockResolvedValue(off);
    const dispose = installRelayChipDragMain(d);
    expect(pluginWindowRelayHandler(PLUGIN_CHIP_DRAG_METHOD)).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(d.listen).toHaveBeenCalledTimes(1);
    dispose();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pluginWindowRelayHandler(PLUGIN_CHIP_DRAG_METHOD)).toBeUndefined();
    expect(off).toHaveBeenCalled();
  });

  it("a failed subscription is logged, not thrown", async () => {
    const d = deps();
    d.listen.mockRejectedValue(new Error("no ipc"));
    const dispose = installRelayChipDragMain(d);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(() => dispose()).not.toThrow();
  });
});
