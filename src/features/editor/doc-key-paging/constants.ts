/** 文档预览（PPT 幻灯片等）键盘翻页的键位与判定用常量。 */

export const PAGE_STEP = {
  FIRST: "first",
  PREV: "prev",
  NEXT: "next",
  LAST: "last",
} as const;
export type PageStep = (typeof PAGE_STEP)[keyof typeof PAGE_STEP];

export const PAGING_KEY = {
  LEFT: "ArrowLeft",
  RIGHT: "ArrowRight",
  UP: "ArrowUp",
  DOWN: "ArrowDown",
  PAGE_UP: "PageUp",
  PAGE_DOWN: "PageDown",
  HOME: "Home",
  END: "End",
  SPACE: " ",
} as const;

/** 不带 Shift 时的键位（参照 PowerPoint / WPS 缩略图栏与放映、Acrobat 单页模式）。 */
export const STEP_BY_KEY: Readonly<Record<string, PageStep>> = {
  [PAGING_KEY.LEFT]: PAGE_STEP.PREV,
  [PAGING_KEY.UP]: PAGE_STEP.PREV,
  [PAGING_KEY.PAGE_UP]: PAGE_STEP.PREV,
  [PAGING_KEY.RIGHT]: PAGE_STEP.NEXT,
  [PAGING_KEY.DOWN]: PAGE_STEP.NEXT,
  [PAGING_KEY.PAGE_DOWN]: PAGE_STEP.NEXT,
  [PAGING_KEY.SPACE]: PAGE_STEP.NEXT,
  [PAGING_KEY.HOME]: PAGE_STEP.FIRST,
  [PAGING_KEY.END]: PAGE_STEP.LAST,
};

export const ESCAPE_KEY = "Escape";

/** 输入法组字中的 keydown 在部分 WebView 上只给出这个 keyCode。 */
export const IME_PROCESS_KEY_CODE = 229;

/** 自己消费按键的原生控件：打字、选选项。 */
export const KEY_OWNING_TAGS: ReadonlySet<string> = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/** 可编辑区域（含嵌套在里面的元素）；显式 false 的不算。 */
export const EDITABLE_SELECTOR = '[contenteditable]:not([contenteditable="false"])';

/** 自绘的文字输入控件。 */
export const TEXTBOX_ROLE_SELECTOR = '[role="textbox"]';

/** 自带方向键导航的复合控件（下拉、菜单、表格、标签栏、树等）。 */
const KEY_OWNING_ROLES = [
  "combobox",
  "grid",
  "listbox",
  "menu",
  "menubar",
  "radiogroup",
  "slider",
  "spinbutton",
  "tablist",
  "textbox",
  "tree",
  "treegrid",
] as const;
const roleSelector = (role: string): string => `[role="${role}"]`;
export const KEY_OWNING_ROLE_SELECTOR = KEY_OWNING_ROLES.map(roleSelector).join(",");

/** 空格是「按下」的控件：留给它自己点击。 */
export const SPACE_ACTIVATED_SELECTOR = 'button,[role="button"],a[href],summary';

/** 打开着的模态框：鼠标悬停翻页不越过它。 */
export const OPEN_MODAL_SELECTOR = '[role="dialog"][aria-modal="true"]';

/** 同源文档 iframe 里浏览器内置阅读器的宿主元素（如 PDF）。 */
export const FRAME_VIEWER_SELECTOR = "embed";

/** 退出文字编辑后接收焦点的翻页根节点标记。 */
export const DOC_PAGING_FOCUS_ROOT_ATTR = "data-doc-paging-focus-root";
