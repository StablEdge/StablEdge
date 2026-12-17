/**
 * 工作区窗口显隐时的滑入 / 滑出动画协调。
 *
 * 常驻工作区（文件 / 对话区 / 编辑器 / 终端）关闭只是藏起来，布局分支看到可见性翻转就地
 * 播放滑出；插件和编辑器分屏关闭是真的从布局树上摘掉，摘掉后内容已不在，没法再播。所以
 * 它们先登记为「正在关闭」——布局按隐藏处理并滑出——动画结束后才真正摘除。
 */
import { create } from "zustand";
import { LOW_GRAPHICS_ATTR } from "../shared/theme/constants";
import { prefersReducedMotion } from "../shared/ui/motion/prefersReducedMotion";
import type { WorkspaceLeafId } from "./workspaceLayoutTree";

/** 滑入 / 滑出共用的时长与缓动；与产物窗口等浮层的收起节奏一致。 */
export const PANE_CLOSE_SLIDE_MS = 260;
export const PANE_CLOSE_SLIDE_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
/** 布局叶子槽位上的标记，值为 leafId；用于判断某块此刻是否真的摆在屏幕上。 */
export const PANE_LEAF_ATTR = "data-workspace-leaf";
/** 正在滑出的槽位标记；插件浮层据此按槽位裁切自己。 */
export const PANE_SLIDING_ATTR = "data-pane-sliding";

const NO_LEAVES: ReadonlySet<WorkspaceLeafId> = new Set();

interface PaneCloseSlideState {
  /** 已登记关闭、等动画播完再摘掉的叶子。 */
  closing: ReadonlySet<WorkspaceLeafId>;
  /** 正在播放滑出的布局分支数；插件浮层在此期间逐帧跟随槽位。 */
  sliding: number;
}

export const usePaneCloseSlideStore = create<PaneCloseSlideState>(() => ({
  closing: NO_LEAVES,
  sliding: 0,
}));

/** 低图形模式（`<html>` 上的标记，见 applyLowGraphics）。 */
function lowGraphicsEnabled(): boolean {
  return (
    typeof document !== "undefined" && document.documentElement.hasAttribute(LOW_GRAPHICS_ATTR)
  );
}

/** 显隐要不要播滑入 / 滑出：用户要求减少动效或开了低图形模式时直接切换。 */
export function shouldAnimatePaneSlide(): boolean {
  return !prefersReducedMotion() && !lowGraphicsEnabled();
}

/**
 * 等正在播的滑入 / 滑出都结束（元素已经按最终尺寸挂好）后再执行 `run`。
 * 先等一帧：显隐刚写进偏好时，布局还没来得及登记动画。
 */
export function afterPaneSlides(run: () => void): void {
  requestAnimationFrame(() => {
    if (usePaneCloseSlideStore.getState().sliding === 0) {
      run();
      return;
    }
    const unsubscribe = usePaneCloseSlideStore.subscribe((state) => {
      if (state.sliding > 0) return;
      unsubscribe();
      requestAnimationFrame(run);
    });
  });
}

function isLeafOnScreen(leafId: WorkspaceLeafId): boolean {
  if (typeof document === "undefined") return false;
  for (const el of document.querySelectorAll<HTMLElement>(`[${PANE_LEAF_ATTR}]`)) {
    if (el.getAttribute(PANE_LEAF_ATTR) !== leafId) continue;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }
  return false;
}

function updateClosing(leafId: WorkspaceLeafId, add: boolean) {
  usePaneCloseSlideStore.setState((state) => {
    const next = new Set(state.closing);
    if (add) next.add(leafId);
    else next.delete(leafId);
    return { closing: next.size === 0 ? NO_LEAVES : next };
  });
}

/**
 * 让某块先滑出、再执行真正的移除 `commit`。不在屏幕上（被藏着、测试环境）或用户要求
 * 减少动效 / 低图形模式时直接移除。同一块重复关闭只认第一次：后来的调用不执行
 * `commit`，返回 false。
 */
export function slidePaneClosed(leafId: WorkspaceLeafId, commit: () => void): boolean {
  if (usePaneCloseSlideStore.getState().closing.has(leafId)) return false;
  if (!shouldAnimatePaneSlide() || !isLeafOnScreen(leafId)) {
    commit();
    return true;
  }
  updateClosing(leafId, true);
  window.setTimeout(() => {
    // 先摘叶子再撤登记，两次更新同批生效，不会在摘除前闪回原位。
    commit();
    updateClosing(leafId, false);
  }, PANE_CLOSE_SLIDE_MS);
  return true;
}

/**
 * 元素是否落在正在滑入 / 滑出的槽位里。内嵌浏览器是原生子窗口，不跟 CSS 过渡走，也不受
 * 槽位 overflow 裁切，会直接以最终尺寸盖在对话区上；它据此在滑动期间先藏起、滑完再显示。
 */
export function isInsideSlidingPane(el: Element): boolean {
  return el.closest(`[${PANE_SLIDING_ATTR}]`) !== null;
}

export function beginPaneSlide(): void {
  usePaneCloseSlideStore.setState((state) => ({ sliding: state.sliding + 1 }));
}

export function endPaneSlide(): void {
  usePaneCloseSlideStore.setState((state) => ({ sliding: Math.max(0, state.sliding - 1) }));
}
