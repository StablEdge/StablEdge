import { extsWhere } from "../../components/editor/fileTypes";

export const ARTIFACT_ICON_SIZE = 22;
export const ARTIFACT_ACTION_ICON_SIZE = 16;
export const ARTIFACT_SOURCE = {
  GENERATED: "generated",
  FOUND: "found",
  MODIFIED: "modified",
  REFERENCE: "reference",
  SUBAGENT_REPORT: "subagent_report",
} as const;

/** 悬停时轻微上浮 + 品牌色描边，按下回落；与系统「减少动画」的兼容在 index.css。 */
export const ARTIFACT_CARD_CLASS =
  "sd-artifact-card group relative flex w-full cursor-pointer items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 transition-[transform,box-shadow,border-color,background-color] duration-200 ease-out hover:-translate-y-0.5 hover:border-brand-border hover:shadow-md active:translate-y-0 active:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";

/** 文件图标底块：悬停卡片时图标略放大。 */
export const ARTIFACT_ICON_TILE_CLASS =
  "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-elevated transition-transform duration-200 ease-out group-hover:scale-110";

/** 操作按钮组：平时淡显，悬停或键盘聚焦到卡片时完全显示。 */
export const ARTIFACT_ACTIONS_CLASS =
  "flex shrink-0 items-center gap-0.5 opacity-50 transition-opacity duration-200 group-hover:opacity-100 group-focus-within:opacity-100";

export const ARTIFACT_ACTION_CLASS =
  "shrink-0 rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-active hover:text-fg active:scale-90 disabled:opacity-40";

/**
 * 安装是插件包产物上唯一"会改变系统状态"的动作，和另存为/打开这类只读动作放在一排时
 * 必须能一眼分出来，所以用品牌色而不是同一套灰。
 */
export const ARTIFACT_ACTION_PRIMARY_CLASS =
  "shrink-0 rounded-md p-1.5 text-brand transition-colors hover:bg-brand-soft hover:text-brand-hover active:scale-90 disabled:opacity-40";

export const ARTIFACT_SAVE_FILTER_NAME = "All Files";
export const ARTIFACT_SAVE_FILTER_EXTENSIONS = ["*"];

export const ARTIFACT_LOG_LABEL = {
  OPEN_WORKSPACE: "agent_output_open_workspace",
  OPEN: "agent_output_open",
  REVEAL: "agent_output_reveal",
  SAVE_AS: "agent_output_save_as",
  OPEN_WITH: "agent_output_open_with",
  OPEN_BROWSER: "agent_output_open_browser",
  DELETE: "agent_output_delete",
  COPY: "agent_output_copy",
  ATTACH: "agent_output_attach",
  SAVE_TO_PROJECT: "subagent_report_save_to_project",
} as const;

/** 调研报告的文件名是 `<worker_id>.md`（宿主 `security::subagent_report::report_path`）。 */
export const SUBAGENT_REPORT_SUFFIX = ".md";

/** 与宿主 `FILE_OWNED_SOURCES` 对齐：这些来源删除产物时连文件一起删，只用于确认文案。 */
export const ARTIFACT_FILE_OWNED_SOURCES = new Set([
  "agent",
  "browser",
  "generated",
  "import",
  "office",
  "subagent_report",
]);

/** 图片图标：取类型注册表里图片大类的扩展名。 */
export const ARTIFACT_IMAGE_EXTENSIONS = extsWhere((spec) => spec.category === "image");

export const ARTIFACT_CODE_EXTENSIONS = new Set(["json", "xml", "css", "js", "ts", "py"]);
