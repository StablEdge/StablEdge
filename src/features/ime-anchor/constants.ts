/**
 * 输入法锚点重锚（Windows / WebView2）的时序、事件与取证常量。设计说明见 `imeReanchor.ts` 文件头。
 */

/**
 * 获焦事件之后等几帧再 blur。
 *
 * 1 帧：让 Chromium 先把这次页面获焦的收尾做完（window `focus` → 元素 `focus` 派发、恢复原聚焦元素），
 * 宿主在同一时刻补发的 `NotifyParentWindowPositionChanged` 也已落地；再早动焦点会与它抢同一拍。
 */
export const IME_REANCHOR_TRIGGER_FRAMES = 1;

/**
 * blur 与 focus 之间隔的帧数。
 *
 * 依据：渲染进程只在每帧开头（`WidgetBase::WillBeginMainFrame` → `UpdateTextInputState`）把文本输入
 * 状态上报浏览器进程。blur 与 focus 落在同一帧里会被合并成「焦点没变」，浏览器进程的 TSF 收不到
 * 「无可编辑 → 文本框」的切换，也就不会重新关联文档、重取 caret 位置。blur 在帧回调里做时，
 * 下一帧开头才上报「无可编辑」，所以要隔到第 2 个帧回调再 focus：每一种状态都至少上报一次。
 * 旧实现固定等 60ms（外部项目实测值）；按帧计时在 60Hz 下约 16～33ms，主线程忙时随帧顺延而不会提前。
 */
export const IME_REANCHOR_GAP_FRAMES = 2;

/**
 * 帧回调迟迟不来（页面不可见时 rAF 暂停）时，最多让输入框失焦这么久就强制还原。
 *
 * 只是兜底，不是正常路径：取值要远大于 {@link IME_REANCHOR_GAP_FRAMES} 帧（30Hz 下两帧约 66ms），
 * 免得主线程稍忙时定时器抢在帧之前把焦点还回去、让这次重锚落空。
 */
export const IME_REANCHOR_GAP_FALLBACK_MS = 250;

/** 宿主没有 `requestAnimationFrame` 时用定时器模拟一帧的时长（60Hz）。 */
export const IME_FRAME_FALLBACK_MS = 16;

/** 拖动改尺寸时 `resize` 连发：停下这么久后再重锚一次。 */
export const IME_REANCHOR_RESIZE_DEBOUNCE_MS = 120;

/** 输入法正在处理按键时 `keydown.keyCode` 的取值（VK_PROCESSKEY）。 */
export const IME_PROCESS_KEY_CODE = 229;

/** 视为文本输入框、需要重锚的 `<input type>`；其它类型（按钮、复选框等）不会进入组字。 */
export const IME_TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  "",
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
]);

/** `contenteditable` 属性中表示可编辑的取值。 */
export const IME_EDITABLE_ATTR_VALUES: ReadonlySet<string> = new Set([
  "",
  "true",
  "plaintext-only",
]);

/** 重锚期间要拦下的焦点事件：不让各处 onBlur（提交改名、收起菜单等）把这次转移当真。 */
export const IME_REANCHOR_SUPPRESSED_EVENTS = ["blur", "focusout", "focus", "focusin"] as const;

/** 重锚中途放弃（焦点真的去了别处）时补发给原元素的失焦事件，顺序同 Chromium。 */
export const IME_REANCHOR_REPLAYED_BLUR_EVENTS = [
  { type: "blur", bubbles: false },
  { type: "focusout", bubbles: true },
] as const;

/** 触发一次重锚的来源。 */
export const IME_REANCHOR_REASON = {
  /** 渲染进程真正拿到焦点：window `focus`。主路径。 */
  WINDOW_FOCUS: "window-focus",
  /** 页面从隐藏变为可见且已有焦点（最小化还原等）。 */
  VISIBLE: "visible",
  /** 宿主 tauri `Focused(true)`，页面已有焦点却没有收到 window `focus` 时兜底。 */
  NATIVE_FOCUS: "native-focus",
  RESIZE: "resize",
} as const;
export type ImeReanchorReason = (typeof IME_REANCHOR_REASON)[keyof typeof IME_REANCHOR_REASON];

/** 来自渲染进程 DOM 事件的来源：有它们时宿主焦点事件不再重复触发。 */
export const IME_DOM_FOCUS_REASONS: ReadonlySet<ImeReanchorReason> = new Set([
  IME_REANCHOR_REASON.WINDOW_FOCUS,
  IME_REANCHOR_REASON.VISIBLE,
]);

/** 一次重锚的收尾方式，只用于取证日志与测试断言。 */
export const IME_REANCHOR_OUTCOME = {
  /** 隔够帧数后正常还原。 */
  REFOCUSED: "refocused",
  /** 间隔内用户按键，立即还原。 */
  KEY: "key",
  /** 间隔内用户按下指针，不再抢回。 */
  POINTER: "pointer",
  /** 间隔内应用代码把焦点移到了别的元素，不再抢回。 */
  FOCUS_MOVED: "focus-moved",
  /** 间隔内页面失焦（又切走了），立即还原。 */
  WINDOW_BLUR: "window-blur",
  /** 帧迟迟不来，兜底定时器还原。 */
  FALLBACK: "fallback-timer",
  /** 护栏卸载。 */
  DISPOSED: "disposed",
} as const;
export type ImeReanchorOutcome = (typeof IME_REANCHOR_OUTCOME)[keyof typeof IME_REANCHOR_OUTCOME];

/** 不该把焦点抢回原元素的收尾方式。 */
export const IME_REANCHOR_NO_REFOCUS: ReadonlySet<ImeReanchorOutcome> = new Set([
  IME_REANCHOR_OUTCOME.POINTER,
  IME_REANCHOR_OUTCOME.FOCUS_MOVED,
]);

/** 推迟重锚的原因。 */
export const IME_REANCHOR_DEFER = {
  COMPOSING: "composing",
  POINTER_HELD: "pointer-held",
} as const;
export type ImeReanchorDefer = (typeof IME_REANCHOR_DEFER)[keyof typeof IME_REANCHOR_DEFER];

/** 组字标记被清除的原因：正常结束，或 compositionend 丢失时的兜底。 */
export const IME_COMPOSITION_SETTLE = {
  END: "composition-end",
  /** 来了一个既不在组字、也不是输入法处理中的按键：说明组字早已结束。 */
  STALE_KEYDOWN: "stale-keydown",
  /** 来了一个非组字的 input：输入法已直接上屏。 */
  STALE_INPUT: "stale-input",
} as const;
export type ImeCompositionSettle =
  (typeof IME_COMPOSITION_SETTLE)[keyof typeof IME_COMPOSITION_SETTLE];

/** 重锚间隔内按键的分类；只记类别，不记按了什么。 */
export const IME_KEY_CLASS = {
  /** 输入法在处理（keyCode 229 / isComposing）。 */
  IME: "ime",
  /** 会直接上屏的可打印字符：输入法没接管，可能冒出英文字母（报告 R3'）。 */
  PRINTABLE: "printable",
  OTHER: "other",
} as const;
export type ImeKeyClass = (typeof IME_KEY_CLASS)[keyof typeof IME_KEY_CLASS];

/** 取证日志前缀，与宿主 `[ime-anchor]` 一致，方便同一关键字检索。 */
export const IME_ANCHOR_LOG_PREFIX = "[ime-anchor]";

/**
 * `true`：前端取证日志按 info 进 host.log（发布版可见）；`false`：按 debug（宿主默认过滤掉，
 * 设 `RUST_LOG=renderer_trace=debug` 可放开）。与宿主 `IME_TRACE_AT_INFO`
 * （`src-tauri/src/app_lifecycle/ime_trace.rs`）成对翻转。交付保持 `false`。
 */
export const IME_ANCHOR_TRACE_AT_INFO = false;
