/**
 * 能不能把焦点交给对话输入框：页面 / 对话切换后的聚焦与切回窗口后的恢复共用这一套判定。
 *
 * - 有打开着的弹窗、菜单、下拉、命令面板：不抢（等它关掉，超时放弃）；
 * - 焦点在别的输入框 / 编辑器（Monaco、终端、Office、插件 iframe）里：不抢；
 * - 组字中、输入法重锚中：不打断（等）；
 * - 切回窗口的恢复更严：只有焦点此刻空着（落在 body 上）才还回去，停在任何别的元素上都算用户的选择。
 */
import { isForeignEditableFocused } from "../../../components/editor/terminalFocusGuard";
import { isReanchorTarget } from "../../ime-anchor/editableTarget";
import {
  COMPOSER_FOCUS_BLOCKING_LAYER_SELECTOR,
  COMPOSER_FOCUS_FOREIGN_OWNER_SELECTOR,
  COMPOSER_FOCUS_MODE,
  COMPOSER_FOCUS_VERDICT,
  type ComposerFocusMode,
  type ComposerFocusVerdict,
} from "./constants";

/** 元素此刻是否真的排进了版面；测试里 jsdom 没有布局，由调用方注入。 */
export type DisplayProbe = (el: Element) => boolean;

/** 有面积才算显示着：祖先 `display:none`、关着的下拉 / 弹窗壳都没有面积。 */
export function hasLayoutBox(el: Element): boolean {
  for (const rect of Array.from(el.getClientRects())) {
    if (rect.width > 0 && rect.height > 0) return true;
  }
  return false;
}

/** 页面上打开着的弹窗、菜单、下拉或命令面板；没有为 null。 */
export function findBlockingLayer(doc: Document, isDisplayed: DisplayProbe): Element | null {
  for (const layer of Array.from(doc.querySelectorAll(COMPOSER_FOCUS_BLOCKING_LAYER_SELECTOR))) {
    if (isDisplayed(layer)) return layer;
  }
  return null;
}

/** 焦点空着：文档里没有焦点元素，或落在 body / 根节点上（被隐藏的元素失焦后就落在这里）。 */
export function isFocusIdle(doc: Document): boolean {
  const active = doc.activeElement;
  return active === null || active === doc.body || active === doc.documentElement;
}

export function isFocusWithin(target: Element, active: Element | null): boolean {
  return active !== null && (active === target || target.contains(active));
}

/**
 * 焦点正被输入框以外的编辑区占着：别的输入框 / 文本域 / contenteditable（含 Monaco、xterm 的
 * 隐藏输入区）、Office 编辑器、插件 iframe 等内嵌文档。按钮、标签、列表项不算占用。
 */
export function isFocusOccupied(active: Element | null, target: Element): boolean {
  if (!active || isFocusWithin(target, active)) return false;
  if (active.closest(COMPOSER_FOCUS_FOREIGN_OWNER_SELECTOR)) return true;
  return isForeignEditableFocused(active, target);
}

export interface ComposerFocusContext {
  doc: Document;
  target: HTMLElement;
  mode: ComposerFocusMode;
  /** 页面里正在组字。 */
  composing: boolean;
  /** 输入法重锚的 blur → focus 间隔中。 */
  reanchoring: boolean;
  isDisplayed: DisplayProbe;
}

/** 一次聚焦请求此刻的结论；`WAIT` 由调用方下一帧再判。 */
export function judgeComposerFocus(ctx: ComposerFocusContext): ComposerFocusVerdict {
  const { doc, target } = ctx;
  if (!target.isConnected || !isReanchorTarget(target)) return COMPOSER_FOCUS_VERDICT.DROP;
  const active = doc.activeElement;
  if (isFocusWithin(target, active)) return COMPOSER_FOCUS_VERDICT.DONE;
  if (ctx.composing || ctx.reanchoring) return COMPOSER_FOCUS_VERDICT.WAIT;
  const taken =
    ctx.mode === COMPOSER_FOCUS_MODE.RESTORE ? !isFocusIdle(doc) : isFocusOccupied(active, target);
  if (taken) return COMPOSER_FOCUS_VERDICT.DROP;
  if (!ctx.isDisplayed(target) || findBlockingLayer(doc, ctx.isDisplayed)) {
    return COMPOSER_FOCUS_VERDICT.WAIT;
  }
  return COMPOSER_FOCUS_VERDICT.APPLY;
}
