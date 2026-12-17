/**
 * 控制器在形态切换期间会摸 `<html>`（整棵树先藏起来，见 `beginFormSwap`），
 * 所以这个 `.test.ts` 要显式要一个 DOM，而不是默认的 node 环境。
 *
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
  invokeCommand: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../platform/dialog", () => ({ pickDirectoryPath: vi.fn() }));
vi.mock("../../stores/browserOverlaySuspend", () => ({
  suspendBrowserViewsForOverlay: vi.fn(),
  resumeBrowserViewsForOverlay: vi.fn(),
}));

import { useChatStore } from "../../stores/chatStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { WindowFormState, WorkspaceInfo } from "../../generated/commands";
import { PREF_KEY_ISLAND_THREAD, PREF_KEY_ISLAND_WORKSPACE } from "./islandPrefs";
import { useIslandStore } from "./islandStore";
import {
  collapseIsland,
  enterIsland,
  exitIsland,
  expandIsland,
  ISLAND_HINT_BAR_WIDTH,
  predictHintSide,
  resolveIslandThreadId,
  setIslandLayout,
  resolveIslandWorkspaceUuid,
} from "./islandController";

const WS: WorkspaceInfo = {
  uuid: "ws-island",
  path: "D:/island",
  name: "岛",
  created_at: "0",
  last_opened_at: "0",
  is_pinned: false,
  kind: "local",
  ssh_profile_id: null,
  availability: "available",
  archived_at: null,
};

/** 让形态命令返回给定状态，其余命令照常无返回。 */
function hostForm(state: Pick<WindowFormState, "form" | "layout" | "anchor">) {
  invokeCmd.mockImplementation((cmd: string) =>
    Promise.resolve(
      cmd === "window_set_form" || cmd === "window_get_form"
        ? { ...state, orbSize: 112, capsuleWidth: 460, capsuleHeight: 680, hintSide: "left" }
        : undefined,
    ),
  );
}

function setPrefs(values: Record<string, string>) {
  useUiPreferences.setState({
    loaded: true,
    values,
    set: (k, v) => useUiPreferences.setState((s) => ({ values: { ...s.values, [k]: v } })),
  });
}

beforeEach(() => {
  invokeCmd.mockReset();
  // chatStore.createThread 等会顺带调宿主命令；默认全部成功且无返回值。
  invokeCmd.mockResolvedValue(undefined);
  useIslandStore.setState({
    form: "workspace",
    layout: "orb",
    setupOpen: false,
    transitioning: false,
  });
  useWorkspaceStore.setState({
    state: {
      mode: "local",
      projects_home: null,
      projects_home_configured: true,
      active_workspace: null,
      workspaces: [WS],
    },
  } as never);
  useChatStore.setState({ threads: [], activeThreadId: null, segmentsByThread: {} } as never);
  setPrefs({});
});

/** 把窗口摆到屏幕上的某处（jsdom 里这些属性默认是 0）；返回还原函数。 */
function placeWindow(at: { screenX: number; outerWidth: number; availLeft: number }) {
  const spies = [
    vi.spyOn(window, "screenX", "get").mockReturnValue(at.screenX),
    vi.spyOn(window, "outerWidth", "get").mockReturnValue(at.outerWidth),
  ];
  Object.defineProperty(window.screen, "availLeft", { value: at.availLeft, configurable: true });
  return () => {
    spies.forEach((spy) => spy.mockRestore());
    Reflect.deleteProperty(window.screen, "availLeft");
  };
}

describe("predictHintSide", () => {
  it("puts the bar on the left when it fits, otherwise on the right", () => {
    let restore = placeWindow({ screenX: 1700, outerWidth: 112, availLeft: 0 });
    expect(predictHintSide()).toBe("left");
    restore();
    // 刚好放下（锚点 - 整条宽 = 工作区左边）仍算左边，与宿主 `>=` 一致。
    restore = placeWindow({ screenX: ISLAND_HINT_BAR_WIDTH, outerWidth: 112, availLeft: 0 });
    expect(predictHintSide()).toBe("left");
    restore();
    restore = placeWindow({ screenX: -1900, outerWidth: 112, availLeft: -1920 });
    expect(predictHintSide()).toBe("right");
    restore();
  });
});

describe("island workspace / thread resolution", () => {
  it("workspace uuid must still exist in the project list", () => {
    expect(resolveIslandWorkspaceUuid()).toBeNull();
    setPrefs({ [PREF_KEY_ISLAND_WORKSPACE]: "ws-island" });
    expect(resolveIslandWorkspaceUuid()).toBe("ws-island");
    setPrefs({ [PREF_KEY_ISLAND_WORKSPACE]: "gone" });
    expect(resolveIslandWorkspaceUuid()).toBeNull();
  });

  it("creates the island thread bound to the island workspace when missing", () => {
    setPrefs({ [PREF_KEY_ISLAND_WORKSPACE]: "ws-island" });
    const id = resolveIslandThreadId();
    expect(id).toBeTruthy();
    const thread = useChatStore.getState().threads.find((t) => t.id === id);
    expect(thread?.workspaceUuid).toBe("ws-island");
    expect(useUiPreferences.getState().values[PREF_KEY_ISLAND_THREAD]).toBe(id);
  });

  it("reuses the stored thread only if it belongs to the island workspace", () => {
    const other = "thread-other";
    useChatStore.setState({
      threads: [
        { id: other, title: "x", workspaceUuid: "ws-other", createdAt: 0, updatedAt: 0 },
      ] as never,
    });
    setPrefs({ [PREF_KEY_ISLAND_WORKSPACE]: "ws-island", [PREF_KEY_ISLAND_THREAD]: other });
    const id = resolveIslandThreadId();
    expect(id).not.toBe(other);
    setPrefs({ [PREF_KEY_ISLAND_WORKSPACE]: "ws-island", [PREF_KEY_ISLAND_THREAD]: id! });
    expect(resolveIslandThreadId()).toBe(id);
  });
});

describe("enterIsland / exitIsland", () => {
  it("opens the setup dialog instead of calling the host when no workspace is set", async () => {
    await enterIsland();
    expect(useIslandStore.getState().setupOpen).toBe(true);
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(useIslandStore.getState().form).toBe("workspace");
  });

  it("mirrors the host form state only after the command succeeds", async () => {
    setPrefs({ [PREF_KEY_ISLAND_WORKSPACE]: "ws-island" });
    hostForm({ form: "island", layout: "orb", anchor: { x: 100, y: 200 } });
    await enterIsland();
    expect(invokeCmd).toHaveBeenCalledWith("window_set_form", {
      request: {
        form: "island",
        anchor: null,
        size: { orb: 112, capsuleWidth: 460, capsuleHeight: 680 },
      },
    });
    expect(useIslandStore.getState().form).toBe("island");
    expect(useUiPreferences.getState().values["island.anchor"]).toBe('{"x":100,"y":200}');

    hostForm({ form: "workspace", layout: "orb", anchor: null });
    await exitIsland();
    expect(useIslandStore.getState().form).toBe("workspace");
  });

  it("orders layout swaps so the window never clips the changing content", async () => {
    // 收起：命令发出前就已经切到小球（胶囊在原尺寸窗口里播完退出动画）。
    useIslandStore.setState({ form: "island", layout: "capsule" });
    let layoutWhenHostCalled: string | null = null;
    invokeCmd.mockImplementation((cmd: string) => {
      if (cmd !== "window_set_island_layout") return Promise.resolve(undefined);
      layoutWhenHostCalled = useIslandStore.getState().layout;
      return Promise.resolve({
        form: "island",
        layout: "orb",
        anchor: null,
        orbSize: 112,
        capsuleWidth: 460,
        capsuleHeight: 680,
      });
    });
    await collapseIsland();
    expect(layoutWhenHostCalled).toBe("orb");
    expect(useIslandStore.getState().layout).toBe("orb");

    // 展开：反过来，宿主把窗口撑大之后才挂胶囊。
    invokeCmd.mockImplementation((cmd: string) => {
      if (cmd !== "window_set_island_layout") return Promise.resolve(undefined);
      layoutWhenHostCalled = useIslandStore.getState().layout;
      return Promise.resolve({
        form: "island",
        layout: "capsule",
        anchor: null,
        orbSize: 112,
        capsuleWidth: 460,
        capsuleHeight: 680,
      });
    });
    await expandIsland();
    expect(layoutWhenHostCalled).toBe("orb");
    expect(useIslandStore.getState().layout).toBe("capsule");
  });

  // 提示条在小球右侧时小球贴窗口左边；提前换成 orb 布局（小球靠右）会在窗口缩小前横跳。
  it("shrinks a hint back to the orb only after the host has resized the window", async () => {
    useIslandStore.setState({ form: "island", layout: "hint", hintSide: "right" });
    let layoutWhenHostCalled: string | null = null;
    invokeCmd.mockImplementation((cmd: string) => {
      if (cmd !== "window_set_island_layout") return Promise.resolve(undefined);
      layoutWhenHostCalled = useIslandStore.getState().layout;
      return Promise.resolve({
        form: "island",
        layout: "orb",
        anchor: null,
        orbSize: 112,
        capsuleWidth: 460,
        capsuleHeight: 680,
        hintSide: "left",
      });
    });
    await collapseIsland();
    expect(layoutWhenHostCalled).toBe("hint");
    expect(invokeCmd).not.toHaveBeenCalledWith("window_set_island_backdrop", expect.anything());
    expect(useIslandStore.getState().layout).toBe("orb");
    expect(useIslandStore.getState().hintSide).toBe("left");
  });

  // 宿主先把窗口向右撑宽：朝向要在调宿主前就写好，小球提前贴左边。
  it("predicts the hint side before the host widens the window", async () => {
    const restore = placeWindow({ screenX: 10, outerWidth: 112, availLeft: 0 });
    useIslandStore.setState({ form: "island", layout: "orb", hintSide: "left" });
    let sideWhenHostCalled: string | null = null;
    invokeCmd.mockImplementation((cmd: string) => {
      if (cmd !== "window_set_island_layout") return Promise.resolve(undefined);
      sideWhenHostCalled = useIslandStore.getState().hintSide;
      return Promise.resolve({
        form: "island",
        layout: "hint",
        anchor: null,
        orbSize: 112,
        capsuleWidth: 460,
        capsuleHeight: 680,
        hintSide: "right",
      });
    });
    await setIslandLayout("hint");
    expect(sideWhenHostCalled).toBe("right");
    expect(useIslandStore.getState().layout).toBe("hint");
    restore();
  });

  it("stays in the workspace when the host refuses", async () => {
    setPrefs({ [PREF_KEY_ISLAND_WORKSPACE]: "ws-island" });
    invokeCmd.mockImplementation((cmd: string) =>
      cmd === "window_set_form" ? Promise.reject(new Error("boom")) : Promise.resolve(undefined),
    );
    await enterIsland();
    expect(useIslandStore.getState().form).toBe("workspace");
    expect(useIslandStore.getState().transitioning).toBe(false);
  });
});
