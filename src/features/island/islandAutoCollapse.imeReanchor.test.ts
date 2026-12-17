/**
 * @vitest-environment jsdom
 *
 * 岛的自动收起与输入法重锚一起工作：重锚间隔里的失焦不收起，重锚收尾后真的失焦照常收起。
 */
import { act, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let focusListener: ((focused: boolean) => void) | null = null;
vi.mock("../../platform/windowFocus", () => ({
  subscribeWindowFocus: (listener: (focused: boolean) => void) => {
    focusListener = listener;
    return Promise.resolve(() => {
      focusListener = null;
    });
  },
}));
vi.mock("../../platform/dialog", () => ({ isNativeDialogOpen: () => false }));
const collapseIsland = vi.fn().mockResolvedValue(undefined);
vi.mock("./islandController", () => ({ collapseIsland: () => collapseIsland() }));

import { useChatStore } from "../../stores/chatStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { IME_REANCHOR_GAP_FRAMES, IME_REANCHOR_TRIGGER_FRAMES } from "../ime-anchor/constants";
import {
  createManualFrames,
  elapse,
  makeTextarea,
  pageBlur,
  pageFocus,
} from "../ime-anchor/imeAnchorTestUtils";
import { installImeReanchorGuard } from "../ime-anchor/imeReanchor";
import { isImeReanchoring, setImeReanchoring } from "../ime-anchor/reanchorFlag";
import {
  ISLAND_BLUR_COLLAPSE_DELAY_MS,
  ISLAND_EXPAND_GRACE_MS,
  useIslandAutoCollapse,
} from "./islandAutoCollapse";
import { useIslandStore } from "./islandStore";

let uninstall: (() => void) | null = null;
let frames = createManualFrames();

function nativeFocus(value: boolean) {
  act(() => focusListener?.(value));
}

function flushFrames(count: number) {
  for (let i = 0; i < count; i += 1) frames.flush();
}

/** 胶囊展开、获焦并过了宽限期，输入框有焦点，然后切回触发重锚并停在间隔里。 */
function capsuleInReanchorGap(): HTMLTextAreaElement {
  renderHook(() => useIslandAutoCollapse("capsule"));
  nativeFocus(true);
  elapse(ISLAND_EXPAND_GRACE_MS);
  const el = makeTextarea();
  pageFocus();
  flushFrames(IME_REANCHOR_TRIGGER_FRAMES);
  expect(isImeReanchoring()).toBe(true);
  return el;
}

beforeEach(() => {
  vi.useFakeTimers();
  focusListener = null;
  collapseIsland.mockClear();
  useUiPreferences.setState({ loaded: true, values: {} });
  useIslandStore.setState({
    form: "island",
    layout: "capsule",
    pinned: false,
    transitioning: false,
  });
  useChatStore.setState({ streamingByThread: {}, segmentsByThread: {} });
  frames = createManualFrames();
  uninstall = installImeReanchorGuard({ win: window, frame: frames.schedule });
});

afterEach(() => {
  uninstall?.();
  uninstall = null;
  document.body.innerHTML = "";
  setImeReanchoring(false);
  vi.useRealTimers();
});

describe("岛自动收起 × 输入法重锚", () => {
  it("间隔还开着（帧停住）时收到原生失焦，复核时仍在重锚中，不收起", () => {
    capsuleInReanchorGap();
    nativeFocus(false);
    elapse(ISLAND_BLUR_COLLAPSE_DELAY_MS + 1);
    expect(isImeReanchoring()).toBe(true);
    expect(collapseIsland).not.toHaveBeenCalled();
  });

  it.each([
    ["正常还原", () => flushFrames(IME_REANCHOR_GAP_FRAMES)],
    ["间隔里点了别处", () => fireEvent.pointerDown(document.body)],
    ["间隔里页面失焦", () => pageBlur()],
  ])("重锚以「%s」收尾后，真的失焦照常收起", (_label, finishSession) => {
    capsuleInReanchorGap();
    finishSession();
    expect(isImeReanchoring()).toBe(false);
    nativeFocus(false);
    elapse(ISLAND_BLUR_COLLAPSE_DELAY_MS + 1);
    expect(collapseIsland).toHaveBeenCalledTimes(1);
  });
});
