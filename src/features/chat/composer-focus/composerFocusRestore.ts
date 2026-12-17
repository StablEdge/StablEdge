/**
 * 对话输入框（composer）焦点恢复：切页 / 切对话后输入框自动获焦，切应用再切回时把焦点还给输入框。
 *
 * ## 为什么之前没修住
 * 对话工作区（`AppLayout` 的 keep-alive）与后台对话标签（`ChatThreadView` 根节点）都用 `hidden`
 * （display:none）保活。焦点在输入框里时切到设置页或别的对话，输入框被隐藏，Chromium 把焦点挪到
 * body；切回来只是去掉 `hidden`，没有任何代码把焦点交给输入框。之后再切应用：宿主
 * `app_lifecycle/webview_focus.rs` 的 `MoveFocus` 只还原页面原先聚焦的元素（此时是 body），
 * `ime-anchor` 的重锚只处理焦点已经在可编辑元素上的情况（body 直接跳过）。两次修复都只是
 * 「保住已有的焦点」，没有人负责「把焦点交给输入框」。
 *
 * ## 做法（一处通用逻辑，各页面不散写 `focus()`）
 * - 输入框重新显示（`displayWatcher`，切页、切对话、新建对话都是这一种）且属于聚焦栏：请求聚焦
 *   （SWITCH），光标回到这个输入框最后一次的位置；
 * - 窗口失焦（DOM `blur`、`visibilitychange` 变隐藏、宿主 `Focused(false)`）时记下焦点是否在输入框里，
 *   连同光标、选区、滚动；重新获焦（DOM `focus`、变可见、宿主 `Focused(true)` 且页面有焦点）后
 *   焦点若空着就还回去（RESTORE）。失焦前焦点不在输入框里的，切回来不动。
 * - 两种请求走同一套判定（`focusGuard.ts`）：弹层开着、组字中、重锚中逐帧重判，
 *   超过 `COMPOSER_FOCUS_REQUEST_TTL_MS` 或用户按下指针就放弃；焦点被别的编辑区占着直接放弃。
 */
import { caretRange } from "../../../components/Chat/chatInput/caretInsert";
import { trackComposition } from "../../ime-anchor/compositionTracker";
import {
  restoreEditing,
  snapshotEditing,
  type EditingSnapshot,
} from "../../ime-anchor/editableTarget";
import {
  afterFrames,
  frameSchedulerFor,
  type FrameScheduler,
} from "../../ime-anchor/frameScheduler";
import type { WindowFocusSource } from "../../ime-anchor/imeReanchor";
import { isImeReanchoring } from "../../ime-anchor/reanchorFlag";
import {
  composerRootContaining,
  isPrimaryComposer,
  mountedComposerRoots,
  subscribeComposerTargets,
} from "./composerTargets";
import {
  COMPOSER_FOCUS_MODE,
  COMPOSER_FOCUS_REQUEST_TTL_MS,
  COMPOSER_FOCUS_RESTORE_SETTLE_FRAMES,
  COMPOSER_FOCUS_SWITCH_SETTLE_FRAMES,
  COMPOSER_FOCUS_VERDICT,
  type ComposerFocusMode,
} from "./constants";
import { resizeDisplayWatcher, type DisplayWatcherFactory } from "./displayWatcher";
import { hasLayoutBox, judgeComposerFocus, type DisplayProbe } from "./focusGuard";

export interface ComposerFocusRestoreOptions {
  /** 注入用：默认真实 window，测试传 jsdom window。 */
  win?: Window;
  /** 宿主窗口焦点（WebView2 失活时 DOM blur 不可靠，需要它兜底）；不传只按 DOM 事件。 */
  focusSource?: WindowFocusSource;
  /** 帧调度；默认 rAF，测试注入可手动推进的实现。 */
  frame?: FrameScheduler;
  now?: () => number;
  /** 页面是否有焦点；默认 `document.hasFocus()`。 */
  hasFocus?: () => boolean;
  /** 「输入框重新显示」的来源；默认 ResizeObserver。 */
  displayWatcher?: DisplayWatcherFactory;
  /** 元素是否排进了版面；默认按面积（jsdom 没有布局，测试注入）。 */
  isDisplayed?: DisplayProbe;
  /** 是否聚焦栏的输入框；默认按栏槽位与 chatStore 的聚焦栏。 */
  isPrimary?: (el: Element) => boolean;
  ttlMs?: number;
}

interface FocusTarget {
  target: HTMLElement;
  /** 失焦前的光标 / 选区 / 滚动；切换请求没有，用输入框最后一次的光标。 */
  snapshot: EditingSnapshot | null;
}

interface FocusRequest extends FocusTarget {
  mode: ComposerFocusMode;
  deadline: number;
}

/** 见 `ime-anchor/imeReanchor.ts` 的同名函数：只认派发给 window 本身的 focus / blur。 */
function isWindowEvent(event: Event): boolean {
  return event.target === event.currentTarget;
}

/** 输入框末尾的折叠光标。 */
function endOf(target: HTMLElement, doc: Document): Range {
  const range = doc.createRange();
  range.selectNodeContents(target);
  range.collapse(false);
  return range;
}

/**
 * 聚焦并还原光标：有失焦前的现场就按现场，否则回到当前 / 最后一次光标，都没有放到末尾。
 *
 * 落点必须在 `focus()` 之前定下来并 clone：选区不在输入框里时，`focus()` 会把光标放到输入框开头
 * （Chromium 与 jsdom 都是），之后再看「选区在不在输入框里」永远为真、末尾兜底永远走不到；
 * `getRangeAt(0)` 拿到的又是活的选区 Range，会被 `focus()` 一并改写。
 */
function focusComposer({ target, snapshot }: FocusTarget, win: Window): void {
  const range = snapshot ? null : (caretRange(target)?.cloneRange() ?? endOf(target, win.document));
  target.focus({ preventScroll: true });
  if (snapshot) {
    restoreEditing(target, snapshot, win);
    return;
  }
  const selection = win.getSelection();
  if (!selection || !range) return;
  selection.removeAllRanges();
  selection.addRange(range);
}

/** 装上全局的输入框焦点恢复，返回卸载函数。没有挂着的输入框时是空操作。 */
export function installComposerFocusRestore(opts: ComposerFocusRestoreOptions = {}): () => void {
  const win = opts.win ?? window;
  const doc = win.document;
  const frame = opts.frame ?? frameSchedulerFor(win);
  const now = opts.now ?? (() => win.performance.now());
  const hasFocus = opts.hasFocus ?? (() => doc.hasFocus());
  const isDisplayed = opts.isDisplayed ?? hasLayoutBox;
  const isPrimary = opts.isPrimary ?? isPrimaryComposer;
  const ttlMs = opts.ttlMs ?? COMPOSER_FOCUS_REQUEST_TTL_MS;

  let disposed = false;
  let pending: FocusRequest | null = null;
  let cancelFrames: (() => void) | null = null;
  /** 最近一次窗口失焦时焦点所在的输入框；不在输入框里为 null。 */
  let saved: FocusTarget | null = null;
  const composition = trackComposition(win, () => {});

  const cancelPending = () => {
    cancelFrames?.();
    cancelFrames = null;
    pending = null;
  };

  function evaluate() {
    cancelFrames = null;
    const current = pending;
    if (disposed || !current) return;
    const verdict = judgeComposerFocus({
      doc,
      target: current.target,
      mode: current.mode,
      composing: composition.active(),
      reanchoring: isImeReanchoring(),
      isDisplayed,
    });
    if (verdict === COMPOSER_FOCUS_VERDICT.WAIT && now() < current.deadline) {
      cancelFrames = afterFrames(frame, 1, evaluate);
      return;
    }
    pending = null;
    if (verdict === COMPOSER_FOCUS_VERDICT.APPLY) focusComposer(current, win);
  }

  const request = (mode: ComposerFocusMode, target: FocusTarget, settleFrames: number) => {
    if (disposed) return;
    cancelPending();
    pending = { ...target, mode, deadline: now() + ttlMs };
    cancelFrames = afterFrames(frame, settleFrames, evaluate);
  };

  const onDeactivate = () => {
    if (disposed) return;
    composition.reset();
    if (pending) {
      // 还没来得及聚焦就又失焦了（一次切回宿主会报 true → false → true）：留到下次获焦。
      saved = { target: pending.target, snapshot: pending.snapshot };
      cancelPending();
      return;
    }
    // 重锚的 blur → focus 间隔里焦点暂时在 body 上，不能当成「焦点不在输入框里」。
    if (isImeReanchoring()) return;
    const root = composerRootContaining(doc.activeElement);
    saved = root ? { target: root, snapshot: snapshotEditing(root, win) } : null;
  };
  const onActivate = () => {
    if (disposed || !saved) return;
    const target = saved;
    saved = null;
    request(COMPOSER_FOCUS_MODE.RESTORE, target, COMPOSER_FOCUS_RESTORE_SETTLE_FRAMES);
  };

  const onWindowFocus = (event: FocusEvent) => {
    if (isWindowEvent(event)) onActivate();
  };
  const onWindowBlur = (event: FocusEvent) => {
    if (isWindowEvent(event)) onDeactivate();
  };
  const onVisibility = () => {
    if (doc.visibilityState === "hidden") onDeactivate();
    else if (hasFocus()) onActivate();
  };
  const onNativeFocus = (focused: boolean) => {
    if (!focused) onDeactivate();
    else if (hasFocus()) onActivate();
  };
  // 用户自己点了哪里：焦点归那次点击，不再替他聚焦。
  const onPointerDown = () => cancelPending();

  const watcher = (opts.displayWatcher ?? resizeDisplayWatcher(win))((el) => {
    if (disposed || !(el instanceof HTMLElement) || !isPrimary(el)) return;
    if (composerRootContaining(el) !== el) return;
    request(
      COMPOSER_FOCUS_MODE.SWITCH,
      { target: el, snapshot: null },
      COMPOSER_FOCUS_SWITCH_SETTLE_FRAMES,
    );
  });
  const watched = new Set<HTMLElement>();
  const syncWatched = () => {
    if (disposed) return;
    const roots = new Set(mountedComposerRoots());
    for (const el of watched) {
      if (roots.has(el)) continue;
      watcher.unwatch(el);
      watched.delete(el);
    }
    for (const el of roots) {
      if (watched.has(el)) continue;
      watched.add(el);
      watcher.watch(el);
    }
  };
  const offTargets = subscribeComposerTargets(syncWatched);
  syncWatched();

  win.addEventListener("focus", onWindowFocus);
  win.addEventListener("blur", onWindowBlur);
  win.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("visibilitychange", onVisibility);

  let unsubscribeFocus: (() => void) | null = null;
  void opts.focusSource?.(onNativeFocus).then((off) => {
    if (disposed) off();
    else unsubscribeFocus = off;
  });

  return () => {
    if (disposed) return;
    disposed = true;
    cancelPending();
    offTargets();
    watcher.dispose();
    watched.clear();
    composition.dispose();
    win.removeEventListener("focus", onWindowFocus);
    win.removeEventListener("blur", onWindowBlur);
    win.removeEventListener("pointerdown", onPointerDown, true);
    doc.removeEventListener("visibilitychange", onVisibility);
    unsubscribeFocus?.();
  };
}
