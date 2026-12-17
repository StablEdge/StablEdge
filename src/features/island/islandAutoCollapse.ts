/**
 * 胶囊失焦自动收回小球：点岛以外的地方就收起，岛才是「用完就走」的快速入口。
 *
 * 以原生窗口焦点为准（WebView2 下 DOM `blur` 不可靠，见 `platform/windowFocus.ts`），并排除
 * 几种不是「用户点了外面」的失焦：
 * - 胶囊已固定（头部「固定」按钮）：用户明确要求它待在原地；
 * - 本窗口打开的系统文件对话框（它就是在拿焦点）；
 * - 形态 / 布局切换途中；
 * - 岛对话的 Agent 正在 / 刚刚用会抢焦点的工具（浏览器、电脑控制）把别的窗口拉到前台，
 *   见 `islandAgentFocus.ts`；
 * - 输入法重锚正在把输入框 blur 再 focus 回来（`features/ime-anchor`）。
 * 失焦后先等 [`ISLAND_BLUR_COLLAPSE_DELAY_MS`] 再判一次：焦点在本应用内部来回（原生菜单、
 * 输入法候选窗）会短暂失焦后立即回来。
 *
 * 岛对话在流式输出中**也**收起：除了上面 Agent 抢焦点的情形，失焦只发生在用户主动去点别的
 * 地方时，那时他已经在看别的窗口，留着胶囊只会挡住他自己。需要盯着输出就固定胶囊。
 *
 * **不要求「本次展开后先收到一次获焦」**。胶囊是在点击小球之后才挂上的，让窗口获得焦点的
 * 那次激活早于订阅，这条要求只能靠订阅时的 `isFocused()` 兜底；而 tauri 在 Windows 上的
 * `isFocused()` 取的是 tao 的 `is_active && is_focused`，其中 `is_focused` 只跟顶层 HWND 的
 * `WM_SETFOCUS` / `WM_KILLFOCUS`（`src-tauri/vendor/tao/src/platform_impl/windows/window_state.rs`），
 * 键盘焦点落在 WebView 子窗口（本仓库启用了 tauri `unstable` 多 WebView，见
 * `src-tauri/src/app_lifecycle/webview_focus.rs`）时它返回 false——窗口明明是前台窗口。
 * 靠它过滤的结果是展开后的**第一次**失焦永远被忽略。
 *
 * 改为：胶囊一挂上就算「已武装」，只把订阅之后真的发生变化的失焦当作失焦（订阅时的现状由
 * `onInitial` 单独报过来，不排收起定时器）。展开后的 [`ISLAND_EXPAND_GRACE_MS`] 内收到的
 * 失焦也不算：那段是胶囊进场动画与页面首帧，焦点在窗口内部搬家（输入框自动聚焦）也会报
 * 一次失焦。
 */
import { useEffect } from "react";
import { isNativeDialogOpen } from "../../platform/dialog";
import { subscribeWindowFocus } from "../../platform/windowFocus";
import { useChatStore } from "../../stores/chatStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { isImeReanchoring } from "../ime-anchor/reanchorFlag";
import { isAgentHoldingFocus } from "./islandAgentFocus";
import { collapseIsland } from "./islandController";
import {
  parseIslandAutoCollapse,
  PREF_KEY_ISLAND_AUTO_COLLAPSE,
  PREF_KEY_ISLAND_THREAD,
} from "./islandPrefs";
import { useIslandStore, type IslandLayout } from "./islandStore";

/** 失焦后再等这么久复核一次，给「焦点只是在本应用内部搬家」留出回流时间。 */
export const ISLAND_BLUR_COLLAPSE_DELAY_MS = 150;
/** 展开后的宽限期：胶囊进场动画 + 页面首帧期间焦点可能还在窗口内部搬家。 */
export const ISLAND_EXPAND_GRACE_MS = 400;

export interface IslandAutoCollapseInput {
  layout: IslandLayout;
  /** 已经过了展开宽限期，可以把失焦当成「用户点了外面」。 */
  armed: boolean;
  focused: boolean;
  /** 胶囊已固定：失焦也不收起。 */
  pinned: boolean;
  /** 失焦由岛对话里 Agent 的抢焦点工具引起。 */
  agentHoldingFocus: boolean;
  dialogOpen: boolean;
  transitioning: boolean;
  /** 输入法重锚的 blur → focus 间隔内：焦点转移是我们自己做的。 */
  imeReanchoring: boolean;
}

export function shouldAutoCollapse(input: IslandAutoCollapseInput): boolean {
  return (
    input.layout === "capsule" &&
    input.armed &&
    !input.focused &&
    !input.pinned &&
    !input.agentHoldingFocus &&
    !input.dialogOpen &&
    !input.transitioning &&
    !input.imeReanchoring
  );
}

/** 判定时刻读岛对话的最新段与流状态；岛对话换了不必重新订阅焦点。 */
function agentHoldingFocus(): boolean {
  const threadId = useUiPreferences.getState().values[PREF_KEY_ISLAND_THREAD];
  if (!threadId) return false;
  const chat = useChatStore.getState();
  return isAgentHoldingFocus({
    segments: chat.segmentsByThread[threadId] ?? [],
    streaming: chat.streamingByThread[threadId],
    now: Date.now(),
  });
}

/** 在 `IslandShell` 里调用；关掉偏好或不在胶囊布局时不订阅焦点。 */
export function useIslandAutoCollapse(layout: IslandLayout): void {
  const enabled = parseIslandAutoCollapse(
    useUiPreferences((s) => s.values[PREF_KEY_ISLAND_AUTO_COLLAPSE]),
  );

  useEffect(() => {
    if (!enabled || layout !== "capsule") return undefined;
    let disposed = false;
    /** 最近一次原生焦点值；订阅时的现状由 `onInitial` 初始化，不算一次失焦。 */
    let focused = false;
    const armedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cancelPending = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    const evaluate = () => {
      timer = null;
      if (disposed) return;
      const island = useIslandStore.getState();
      const collapse = shouldAutoCollapse({
        layout: island.layout,
        armed: Date.now() - armedAt >= ISLAND_EXPAND_GRACE_MS,
        focused,
        pinned: island.pinned,
        agentHoldingFocus: agentHoldingFocus(),
        dialogOpen: isNativeDialogOpen(),
        transitioning: island.transitioning,
        imeReanchoring: isImeReanchoring(),
      });
      if (collapse) void collapseIsland();
    };

    const unsubscribe = subscribeWindowFocus(
      (next) => {
        if (disposed) return;
        focused = next;
        cancelPending();
        if (next) return;
        // 宽限期内的失焦来自展开过程本身，不排收起。
        if (Date.now() - armedAt < ISLAND_EXPAND_GRACE_MS) return;
        timer = setTimeout(evaluate, ISLAND_BLUR_COLLAPSE_DELAY_MS);
      },
      (initial) => {
        if (disposed) return;
        focused = initial;
      },
    );

    return () => {
      disposed = true;
      cancelPending();
      void unsubscribe.then((off) => off());
    };
  }, [enabled, layout]);
}
