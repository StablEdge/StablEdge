/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let focusListener: ((focused: boolean) => void) | null = null;
let focusInitial: ((focused: boolean) => void) | null = null;
vi.mock("../../platform/windowFocus", () => ({
  subscribeWindowFocus: (
    listener: (focused: boolean) => void,
    onInitial?: (focused: boolean) => void,
  ) => {
    focusListener = listener;
    focusInitial = onInitial ?? null;
    return Promise.resolve(() => {
      focusListener = null;
      focusInitial = null;
    });
  },
}));
let dialogOpen = false;
vi.mock("../../platform/dialog", () => ({ isNativeDialogOpen: () => dialogOpen }));
const collapseIsland = vi.fn().mockResolvedValue(undefined);
vi.mock("./islandController", () => ({ collapseIsland: () => collapseIsland() }));

import { useChatStore } from "../../stores/chatStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  ISLAND_BLUR_COLLAPSE_DELAY_MS,
  ISLAND_EXPAND_GRACE_MS,
  shouldAutoCollapse,
  useIslandAutoCollapse,
} from "./islandAutoCollapse";
import type { ChatSegment } from "../../entities/chat/segmentTypes";
import { AGENT_FOCUS_STEAL_WINDOW_MS } from "./islandAgentFocus";
import {
  ISLAND_AUTO_COLLAPSE_OFF,
  PREF_KEY_ISLAND_AUTO_COLLAPSE,
  PREF_KEY_ISLAND_THREAD,
} from "./islandPrefs";
import { useIslandStore } from "./islandStore";
import { setImeReanchoring } from "../ime-anchor/reanchorFlag";

const THREAD = "t-island";
const TURN = "turn-a";
const CALL = "call-1";

function toolSeg(
  segType: "tool_call" | "tool_result",
  toolName: string,
  content = "{}",
): ChatSegment {
  return {
    id: `seg-${segType}-${CALL}`,
    threadId: THREAD,
    turnId: TURN,
    seqNo: segType === "tool_call" ? 1 : 2,
    createdAt: Date.now(),
    role: "assistant",
    segType,
    content,
    toolCallId: CALL,
    toolName,
  };
}

/** 岛对话流式中，Agent 发起了一次工具调用（尚无结果）。 */
function agentStartsTool(toolName: string, content?: string) {
  setPrefs({ [PREF_KEY_ISLAND_THREAD]: THREAD });
  useChatStore.setState({
    streamingByThread: { [THREAD]: { turnId: TURN, streamId: "s" } },
    segmentsByThread: { [THREAD]: [toolSeg("tool_call", toolName, content)] },
  });
}

function agentFinishesTool(toolName: string) {
  const current = useChatStore.getState().segmentsByThread[THREAD] ?? [];
  useChatStore.setState({
    segmentsByThread: { [THREAD]: [...current, toolSeg("tool_result", toolName, "ok")] },
  });
}

function setPrefs(values: Record<string, string>) {
  useUiPreferences.setState({ loaded: true, values });
}
function focus(value: boolean) {
  act(() => focusListener?.(value));
}

/** 订阅时的现状：只初始化状态，不排收起。 */
function snapshot(value: boolean) {
  act(() => focusInitial?.(value));
}

function elapse(ms = ISLAND_BLUR_COLLAPSE_DELAY_MS + 1) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

/** 越过展开宽限期（真实使用里这段时间用来播胶囊进场动画与首帧）。 */
function beginAfterExpand() {
  elapse(ISLAND_EXPAND_GRACE_MS);
}

beforeEach(() => {
  vi.useFakeTimers();
  focusListener = null;
  focusInitial = null;
  collapseIsland.mockClear();
  dialogOpen = false;
  setPrefs({});
  useIslandStore.setState({
    form: "island",
    layout: "capsule",
    pinned: false,
    transitioning: false,
  });
  useChatStore.setState({ streamingByThread: {}, segmentsByThread: {} });
});

afterEach(() => {
  setImeReanchoring(false);
  vi.useRealTimers();
});

describe("shouldAutoCollapse", () => {
  const base = {
    layout: "capsule" as const,
    focused: false,
    armed: true,
    pinned: false,
    agentHoldingFocus: false,
    dialogOpen: false,
    transitioning: false,
    imeReanchoring: false,
  };

  it("collapses a capsule that lost focus", () => {
    expect(shouldAutoCollapse(base)).toBe(true);
  });

  it.each([
    ["still inside the expand grace", { armed: false }],
    ["still focused", { focused: true }],
    ["pinned", { pinned: true }],
    ["the agent is holding focus", { agentHoldingFocus: true }],
    ["dialog open", { dialogOpen: true }],
    ["transitioning", { transitioning: true }],
    ["an IME reanchor is in flight", { imeReanchoring: true }],
    ["already orb", { layout: "orb" as const }],
  ])("keeps open when %s", (_label, patch) => {
    expect(shouldAutoCollapse({ ...base, ...patch })).toBe(false);
  });
});

describe("useIslandAutoCollapse", () => {
  it("collapses after focus then blur", () => {
    renderHook(() => useIslandAutoCollapse("capsule"));
    focus(true);
    beginAfterExpand();
    focus(false);
    expect(collapseIsland).not.toHaveBeenCalled();
    elapse();
    expect(collapseIsland).toHaveBeenCalledTimes(1);
  });

  // 回归：展开胶囊的那次激活早于订阅，订阅时的 isFocused() 在 tao 上可能因为键盘焦点落在
  // WebView 子窗口而报 false。以前这会让「本次展开先获焦」永远不成立，第一次失焦被忽略。
  it("collapses on the first blur even when the subscribe snapshot reported blur", () => {
    renderHook(() => useIslandAutoCollapse("capsule"));
    snapshot(false);
    beginAfterExpand();
    elapse();
    expect(collapseIsland).not.toHaveBeenCalled();
    focus(false);
    elapse();
    expect(collapseIsland).toHaveBeenCalledTimes(1);
  });

  it("ignores blur reported while the capsule is still entering", () => {
    renderHook(() => useIslandAutoCollapse("capsule"));
    focus(true);
    focus(false);
    elapse();
    expect(collapseIsland).not.toHaveBeenCalled();
  });

  it("does not collapse when focus returns within the delay", () => {
    renderHook(() => useIslandAutoCollapse("capsule"));
    focus(true);
    beginAfterExpand();
    focus(false);
    focus(true);
    elapse();
    expect(collapseIsland).not.toHaveBeenCalled();
  });

  it("still collapses while the island thread is streaming", () => {
    useChatStore.setState({ streamingByThread: { [THREAD]: true } as never });
    renderHook(() => useIslandAutoCollapse("capsule"));
    focus(true);
    beginAfterExpand();
    focus(false);
    elapse();
    expect(collapseIsland).toHaveBeenCalledTimes(1);
  });

  it("keeps the capsule when it is pinned", () => {
    renderHook(() => useIslandAutoCollapse("capsule"));
    useIslandStore.setState({ pinned: true });
    focus(true);
    beginAfterExpand();
    focus(false);
    elapse();
    expect(collapseIsland).not.toHaveBeenCalled();
  });

  it("collapses again after the capsule is unpinned", () => {
    renderHook(() => useIslandAutoCollapse("capsule"));
    useIslandStore.setState({ pinned: true });
    focus(true);
    beginAfterExpand();
    focus(false);
    elapse();
    expect(collapseIsland).not.toHaveBeenCalled();
    useIslandStore.setState({ pinned: false });
    focus(true);
    focus(false);
    elapse();
    expect(collapseIsland).toHaveBeenCalledTimes(1);
  });

  it("keeps the capsule while a native dialog is open", () => {
    renderHook(() => useIslandAutoCollapse("capsule"));
    focus(true);
    beginAfterExpand();
    dialogOpen = true;
    focus(false);
    elapse();
    expect(collapseIsland).not.toHaveBeenCalled();
  });

  it("keeps the capsule when an agent browser call steals focus", () => {
    renderHook(() => useIslandAutoCollapse("capsule"));
    focus(true);
    beginAfterExpand();
    agentStartsTool("browser", JSON.stringify({ action: "open", url: "https://a.example" }));
    focus(false);
    elapse();
    expect(collapseIsland).not.toHaveBeenCalled();
  });

  it("keeps the capsule when pc-control moves the foreground window", () => {
    renderHook(() => useIslandAutoCollapse("capsule"));
    focus(true);
    beginAfterExpand();
    agentStartsTool("plugin_worker", JSON.stringify({ worker_id: "main", method: "pc.focus" }));
    focus(false);
    elapse();
    expect(collapseIsland).not.toHaveBeenCalled();
  });

  it("keeps the capsule on a blur right after the stealing tool finished", () => {
    renderHook(() => useIslandAutoCollapse("capsule"));
    focus(true);
    beginAfterExpand();
    agentStartsTool("browser");
    agentFinishesTool("browser");
    focus(false);
    elapse();
    expect(collapseIsland).not.toHaveBeenCalled();
  });

  it("still collapses when the user leaves during a non-stealing tool", () => {
    renderHook(() => useIslandAutoCollapse("capsule"));
    focus(true);
    beginAfterExpand();
    agentStartsTool("take_screenshot");
    focus(false);
    elapse();
    expect(collapseIsland).toHaveBeenCalledTimes(1);
  });

  it("still collapses on a read-only pc-control call", () => {
    renderHook(() => useIslandAutoCollapse("capsule"));
    focus(true);
    beginAfterExpand();
    agentStartsTool("plugin_worker", JSON.stringify({ method: "pc.screenshot" }));
    focus(false);
    elapse();
    expect(collapseIsland).toHaveBeenCalledTimes(1);
  });

  it("collapses again once the post-tool window has expired", () => {
    renderHook(() => useIslandAutoCollapse("capsule"));
    focus(true);
    beginAfterExpand();
    agentStartsTool("browser");
    agentFinishesTool("browser");
    elapse(AGENT_FOCUS_STEAL_WINDOW_MS);
    focus(false);
    elapse();
    expect(collapseIsland).toHaveBeenCalledTimes(1);
  });

  it("ignores an unfinished stealing call once the stream is gone", () => {
    renderHook(() => useIslandAutoCollapse("capsule"));
    focus(true);
    beginAfterExpand();
    agentStartsTool("browser");
    useChatStore.setState({ streamingByThread: {} });
    focus(false);
    elapse();
    expect(collapseIsland).toHaveBeenCalledTimes(1);
  });

  it("keeps the capsule when the blur comes from an IME reanchor", () => {
    renderHook(() => useIslandAutoCollapse("capsule"));
    focus(true);
    beginAfterExpand();
    setImeReanchoring(true);
    focus(false);
    elapse();
    expect(collapseIsland).not.toHaveBeenCalled();
  });

  it("does nothing when the preference is off", () => {
    setPrefs({ [PREF_KEY_ISLAND_AUTO_COLLAPSE]: ISLAND_AUTO_COLLAPSE_OFF });
    renderHook(() => useIslandAutoCollapse("capsule"));
    expect(focusListener).toBeNull();
  });

  it("does not subscribe in orb layout", () => {
    renderHook(() => useIslandAutoCollapse("orb"));
    expect(focusListener).toBeNull();
  });
});
