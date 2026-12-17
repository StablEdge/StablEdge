/**
 * 编辑器选区工具栏（Word / PPT / Excel 共用，外观与交互照搬 Markdown 预览的选区浮条）的适配接口。
 *
 * 编辑器只做三件事：
 * 1. 把当前选区交给工具条：`EditorSelectionSnapshot`（矩形、文字、office 引用、编辑器自己的定位数据）；
 * 2. 提供「带引用复制」：`copy()`，写 text/plain + office 引用 MIME（与右键复制同一份）；
 * 3. 按 `session.annotations` 画高亮（颜色取 `EDITOR_ANNOTATION_FILL_VAR`），标注增删时自然重画。
 *
 * 标注只留在本次打开的编辑器里：不写进文件、不做成 Office 批注，关掉文件就没了。
 * 引用到对话、新建对话、选分屏都由工具条自己做，编辑器不碰聊天侧。
 */
import type { Ref } from "react";
import type { OfficeReference } from "../../../entities/chat";
import type { AnnotationColor } from "../markdown-annotations/constants";

/** 视口坐标（getBoundingClientRect 口径）。工具条默认放在它下方，放不下翻到上方。 */
export interface SelectionRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * 编辑器交给工具条的当前选区。**选区变了就换一个新对象**：工具条按对象身份判断是不是新选区
 * （被 Esc / 点外面 / 滚动收起后，同一个对象不会再弹出来）。没有选区时传 null。
 */
export interface EditorSelectionSnapshot<A = unknown> {
  rect: SelectionRect;
  /** 选中的文字；选中的是对象时写对象的简短描述。备注列表摘录和没有引用时的退路都用它。 */
  text: string;
  /** 结构化引用（Word 段落或区间、PPT 页与 shapeIds、Excel 表名与 A1 区域）；生成不了时为 null。 */
  ref: OfficeReference | null;
  /** 编辑器自己的定位数据（Word 的 DocxRange、Excel 的区域、PPT 的对象 id 等），工具条原样存进标注，不解读。 */
  anchor: A;
}

/** 一条待提交的标注。 */
export interface EditorAnnotation<A = unknown> {
  id: string;
  anchor: A;
  ref: OfficeReference | null;
  quote: string;
  note: string;
  color: AnnotationColor;
}

/** 本文件的待提交清单；`useEditorAnnotationSession(docKey)` 给出，docKey（文件路径）一变就清空。 */
export interface EditorAnnotationSession<A = unknown> {
  annotations: readonly EditorAnnotation<A>[];
  add: (entry: Omit<EditorAnnotation<A>, "id">) => EditorAnnotation<A>;
  remove: (id: string) => void;
  clear: () => void;
}

export interface EditorSelectionToolbarProps<A = unknown> {
  selection: EditorSelectionSnapshot<A> | null;
  session: EditorAnnotationSession<A>;
  /** 带引用复制当前选区，成功返回 true。 */
  copy: () => boolean;
  /** 标注或提交完成后，让编辑器收掉自己的选区（可选）。 */
  onDone?: () => void;
  /** 编辑器的滚动容器：它（或它的祖先）滚动时收起浮条；别处滚动不管。 */
  scrollRootRef?: { readonly current: HTMLElement | null };
  /** 可选：从浮条以外（右键菜单等）调用的入口，见 `EditorSelectionToolbarHandle`。不传时行为不变。 */
  handleRef?: Ref<EditorSelectionToolbarHandle<A>>;
}

/** 写备注之后做什么：只攒进清单 / 连同清单引用到当前对话 / 连同清单新建同项目对话。 */
export const EDITOR_ANNOTATE_ACTION = {
  ANNOTATE: "annotate",
  TO_CHAT: "toChat",
  NEW_CHAT: "newChat",
} as const;
export type EditorAnnotateAction =
  (typeof EDITOR_ANNOTATE_ACTION)[keyof typeof EDITOR_ANNOTATE_ACTION];

/** 三个动作的文案键（`editor` 命名空间）；浮条按钮、备注表单提交按钮、右键菜单共用。 */
export const EDITOR_ANNOTATE_ACTION_LABEL_KEY: Record<EditorAnnotateAction, string> = {
  [EDITOR_ANNOTATE_ACTION.ANNOTATE]: "selectionToolbar.annotate",
  [EDITOR_ANNOTATE_ACTION.TO_CHAT]: "selectionToolbar.annotateToChat",
  [EDITOR_ANNOTATE_ACTION.NEW_CHAT]: "selectionToolbar.annotateNewChat",
};

/**
 * 「引用到对话」（不建标注，直接把选区作为引用写进当前对话输入框）的文案键（`editor` 命名空间）：
 * 沿用 Word / PPT 右键菜单同名项的 key（= OFFICE_REFERENCE_TO_CHAT_KEY），浮条和 Excel 右键菜单共用。
 */
export const EDITOR_QUOTE_TO_CHAT_LABEL_KEY = "office.reference.toChat";

/** 浮条各按钮的 data-testid。 */
export const EDITOR_SELECTION_TEST_ID = {
  COPY: "editor-selection-copy",
  QUOTE_TO_CHAT: "editor-selection-quote-to-chat",
  ANNOTATE: "editor-selection-annotate",
  ANNOTATE_TO_CHAT: "editor-selection-annotate-to-chat",
  ANNOTATE_NEW_CHAT: "editor-selection-annotate-new-chat",
} as const;

/**
 * 从外部驱动浮条（比如 Excel 单格的右键菜单）。快照由调用方给，和编辑器当前选区无关；
 * 浮条会在快照的矩形处弹出，之后的收起、选分屏、收尾（清单清空、调 onDone）都和点浮条按钮一样。
 */
export interface EditorSelectionToolbarHandle<A = unknown> {
  /** 对指定快照打开写备注面板；确认后按 action 处理（同浮条上对应的按钮）。 */
  openNote: (snapshot: EditorSelectionSnapshot<A>, action: EditorAnnotateAction) => void;
  /**
   * 不写备注直接执行：快照以空备注、默认颜色加进清单，再连同已攒的一起引用到当前对话 / 新建对话。
   * 多个对话分屏时在快照处弹出分屏选择。没有可写的对话（toChat）或新建失败时返回 false，
   * 前者不动清单，后者快照留在清单里。
   */
  run: (
    snapshot: EditorSelectionSnapshot<A>,
    action: Exclude<EditorAnnotateAction, "annotate">,
  ) => boolean;
  /**
   * 「引用到对话」（同浮条上的按钮）：不建标注、不动清单，只把这个快照落成引用写进当前对话输入框；
   * 多个对话分屏时在快照处弹出分屏选择。没有可写的对话时返回 false。
   */
  quote: (snapshot: EditorSelectionSnapshot<A>) => boolean;
}

export interface EditorAnnotationBatchBarProps<A = unknown> {
  session: EditorAnnotationSession<A>;
}

/** 标注高亮的填充色变量，与 Markdown 预览的 `::highlight(sd-annotation-*)` 同色。canvas 用 getComputedStyle 读。 */
export const EDITOR_ANNOTATION_FILL_VAR: Record<AnnotationColor, string> = {
  yellow: "--warning-border",
  green: "--success-border",
  blue: "--info-border",
  red: "--danger-border",
};
