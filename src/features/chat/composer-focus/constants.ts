/**
 * 对话输入框（composer）焦点恢复的时序与判定常量。设计说明见 `composerFocusRestore.ts` 文件头。
 */
import { BUBBLE_EDIT_OVERLAY_SELECTOR } from "../../../components/Chat/constants";
import { IME_REANCHOR_TRIGGER_FRAMES } from "../../ime-anchor/constants";
import { OFFICE_EDITOR_ATTR } from "../../office-save/constants";

/**
 * 输入框重新显示（切页 / 切对话）后等几帧再聚焦：让同一次切换里弹窗的 autoFocus、
 * 别处的聚焦逻辑先落定，判定看到的是切换完成后的焦点。
 */
export const COMPOSER_FOCUS_SWITCH_SETTLE_FRAMES = 1;

/**
 * 窗口重新获焦后等几帧再恢复：WebView2 `MoveFocus` 会先把页面原先聚焦的元素还回来；
 * 输入法重锚（`ime-anchor`）在第 {@link IME_REANCHOR_TRIGGER_FRAMES} 帧开始，这里排在它之后，
 * 重锚进行中会看到「重锚中」标记而继续等，不会在 blur → focus 的间隔里插手。
 */
export const COMPOSER_FOCUS_RESTORE_SETTLE_FRAMES = IME_REANCHOR_TRIGGER_FRAMES + 1;

/**
 * 一次聚焦请求最多等这么久（毫秒）：弹窗关闭动画、重锚间隔、组字都在这段时间里逐帧重判；
 * 超时仍不满足就放弃，不会在用户早已转去做别的事之后突然把焦点拉回来。
 */
export const COMPOSER_FOCUS_REQUEST_TTL_MS = 600;

/**
 * 打开着就不抢焦点的弹层：弹窗、菜单、下拉、Popover、命令面板（都是 `role="dialog"` 的模态壳）。
 * 沿用编辑态气泡判定「浮层」的同一份选择器，再补上它没列的几类。
 * 关着的下拉 / 弹窗留在 DOM 里但没有版面面积，由判定函数按面积排除。
 */
export const COMPOSER_FOCUS_BLOCKING_LAYER_SELECTOR = [
  BUBBLE_EDIT_OVERLAY_SELECTOR,
  '[role="alertdialog"]',
  ".ant-picker-dropdown",
  ".ant-drawer-open",
].join(",");

/**
 * 焦点停在这些元素里时视为被别的编辑区占着：插件 iframe / 内嵌文档、Office 编辑器。
 * 输入框、文本域、contenteditable（Monaco、xterm 的隐藏输入区）另由
 * `terminalFocusGuard.isForeignEditableFocused` 判定。
 */
export const COMPOSER_FOCUS_FOREIGN_OWNER_SELECTOR = [
  "iframe",
  "embed",
  "object",
  `[${OFFICE_EDITOR_ATTR}]`,
].join(",");

/** 聚焦请求的来源。 */
export const COMPOSER_FOCUS_MODE = {
  /** 输入框重新显示（切页、切对话、新建对话）：焦点没被别的编辑区占着就聚焦。 */
  SWITCH: "switch",
  /** 切应用再切回：失焦前焦点在输入框里，且焦点此刻空着，才还回去。 */
  RESTORE: "restore",
} as const;
export type ComposerFocusMode = (typeof COMPOSER_FOCUS_MODE)[keyof typeof COMPOSER_FOCUS_MODE];

/** 一次判定的结论。 */
export const COMPOSER_FOCUS_VERDICT = {
  /** 焦点已在输入框里，什么都不用做。 */
  DONE: "done",
  /** 条件满足，现在聚焦。 */
  APPLY: "apply",
  /** 暂时不行（弹层开着、组字中、重锚中、输入框还没排进版面），下一帧再判。 */
  WAIT: "wait",
  /** 不该聚焦（焦点被别处占着、输入框已卸载或只读），放弃这次请求。 */
  DROP: "drop",
} as const;
export type ComposerFocusVerdict =
  (typeof COMPOSER_FOCUS_VERDICT)[keyof typeof COMPOSER_FOCUS_VERDICT];
