/**
 * 打开方式的抽象值（方案 §3.2）。
 *
 * - `app`：应用内（编辑器栏显示时开编辑器标签，隐藏时开临时预览窗）。
 * - `external:<id>`：宿主探测到的外部程序（`FS_LIST_EXTERNAL_EDITORS` 的 id）。
 * - `handler:<token>`：「选择其他应用…」里选定的本机程序（P4，宿主签发的 token）。
 * - `system`：系统默认程序；`browser`：系统浏览器（仅网页）；`reveal`：在文件管理器中显示。
 * - `inherit`：细则专用，跟随大类。
 */
import type { OpenCategory } from "../../components/editor/fileTypes";

export const OPEN_CHOICE = {
  APP: "app",
  SYSTEM: "system",
  BROWSER: "browser",
  REVEAL: "reveal",
  INHERIT: "inherit",
} as const;

export const EXTERNAL_CHOICE_PREFIX = "external:";
export const HANDLER_CHOICE_PREFIX = "handler:";
/** 插件编辑器：`plugin:<pluginId>/<editorId>`。只用于菜单项与「记住的选择」，不进 `files.openWith`。 */
export const PLUGIN_CHOICE_PREFIX = "plugin:";
export const PLUGIN_CHOICE_SEPARATOR = "/";
/** 插件提示框里「用默认方式打开」并记住：该扩展名之后不再提示。 */
export const PLUGIN_CHOICE_REMEMBER_DEFAULT = "default";
/**
 * 清单 `editors[].priority` 取 `option` 的编辑器只进「打开方式」菜单，不触发「用插件打开？」提示、
 * 也不列在提示框里；`default` 的是该扩展名的默认打开方式候选。
 */
export const PLUGIN_EDITOR_PRIORITY_OPTION = "option";

export type ExternalChoice = `${typeof EXTERNAL_CHOICE_PREFIX}${string}`;
export type HandlerChoice = `${typeof HANDLER_CHOICE_PREFIX}${string}`;
export type PluginChoice = `${typeof PLUGIN_CHOICE_PREFIX}${string}`;

export type OpenChoice =
  | typeof OPEN_CHOICE.APP
  | typeof OPEN_CHOICE.SYSTEM
  | typeof OPEN_CHOICE.BROWSER
  | typeof OPEN_CHOICE.REVEAL
  | ExternalChoice
  | HandlerChoice;

export type OpenSetting = OpenChoice | typeof OPEN_CHOICE.INHERIT;

/** 受设置控制的入口（方案 §3.3），用于日志与测试；行为差异只在 `fileTree` 与 `imageLightbox`。 */
export type OpenSource =
  | "fileTree"
  | "chatPath"
  | "toolCard"
  | "artifact"
  | "editChanges"
  | "git"
  | "searchResult"
  | "officeChip"
  | "imageLightbox"
  /** 媒体查看器内的入口（视频 chip 等）。 */
  | "mediaViewer";

/** 偏好存储形状（`files.openWith`，只存与默认值不同的项）。 */
export interface OpenWithPrefs {
  v: number;
  /** 写入时的系统；与当前系统不同时 `external:` / `handler:` 项作废。 */
  os: string;
  categories: Partial<Record<OpenCategory, OpenChoice>>;
  exts: Record<string, OpenSetting>;
  /** `handler:` 项的显示名，便于设置页展示（token → 名称）。 */
  handlerNames?: Record<string, string>;
}

/** 解析结果：调用方据此执行。 */
export type OpenAction =
  | { kind: "app" }
  | { kind: "system" }
  | { kind: "browser" }
  | { kind: "reveal" }
  | { kind: "external"; editorId: string }
  | { kind: "handler"; token: string }
  /** 插件编辑器打开（内置不支持的扩展名且记住了该插件，或菜单显式选择）。 */
  | { kind: "pluginEditor"; pluginId: string; editorId: string }
  /** 内置不支持但有插件编辑器候选、还没记住选择：弹提示框。 */
  | { kind: "pluginPrompt" }
  /** 文件树在编辑器栏隐藏时弹打开方式选择框。 */
  | { kind: "chooser" }
  /** 图片入口保持灯箱（图片大类未设为系统默认时）。 */
  | { kind: "lightbox" }
  /** 本机网页可播的视频选了「应用内」：在媒体查看器里播放。 */
  | { kind: "mediaViewer" }
  /** 远程文件应用内也打不开：提示下载。 */
  | { kind: "remoteUnsupported" }
  /** 本机插件包（`.seplugin`）：交给安装审阅框，不进编辑器。 */
  | { kind: "pluginInstall" }
  /** 本机主题包（`.sdt`）：交给主题导入审阅框，不进编辑器。 */
  | { kind: "themeImport" };

export interface OpenRequest {
  path: string;
  source: OpenSource;
  /** 路径属于 SSH 远程工作区。 */
  remote?: boolean;
  /** Ctrl / ⌘ 点击：强制应用内。 */
  direct?: boolean;
  isDirectory?: boolean;
}

export function isExternalChoice(choice: string): choice is ExternalChoice {
  return choice.startsWith(EXTERNAL_CHOICE_PREFIX);
}

export function isHandlerChoice(choice: string): choice is HandlerChoice {
  return choice.startsWith(HANDLER_CHOICE_PREFIX);
}

export function isPluginChoice(choice: string): choice is PluginChoice {
  return choice.startsWith(PLUGIN_CHOICE_PREFIX);
}

/** 编辑器是否是默认打开方式候选（`priority` 不是 `option`）。 */
export function isPreferredPluginEditor(candidate: { priority?: string }): boolean {
  return candidate.priority !== PLUGIN_EDITOR_PRIORITY_OPTION;
}

export function pluginChoiceOf(pluginId: string, editorId: string): PluginChoice {
  return `${PLUGIN_CHOICE_PREFIX}${pluginId}${PLUGIN_CHOICE_SEPARATOR}${editorId}`;
}

/** 解析 `plugin:<pluginId>/<editorId>`；格式不对时返回 null。 */
export function parsePluginChoice(choice: string): { pluginId: string; editorId: string } | null {
  if (!isPluginChoice(choice)) return null;
  const body = choice.slice(PLUGIN_CHOICE_PREFIX.length);
  const at = body.lastIndexOf(PLUGIN_CHOICE_SEPARATOR);
  if (at <= 0 || at === body.length - 1) return null;
  return { pluginId: body.slice(0, at), editorId: body.slice(at + 1) };
}
