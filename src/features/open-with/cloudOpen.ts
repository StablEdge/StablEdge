/**
 * 云盘文件的「打开」决策（方案 §3.3 第 3 条、§3.7，纯函数）。
 *
 * - 应用内能预览、且用户没有为它改过打开方式：照旧应用内预览。
 * - 用户改成了系统类动作，或应用内预览不了（如 docx）：下载到本机缓存后打开；
 *   设成「应用内」但预览不了的按系统默认程序打开。
 * - 脚本与可执行类：不下载打开，只走预览窗（预览窗里也不出打开按钮）。
 * - 外部编辑器 / 系统浏览器：宿主只下载（`none`），前端拿到本机路径后再交给它们。
 */
import type { StorageObject } from "../../api/storageApi";
import { fileHasTrait, openCategoryOfExt } from "../../components/editor/fileTypes";
import { extension, previewKind } from "../../components/KnowledgeBase/cloudPreviewKind";
import { effectiveChoiceForExt, isChoiceAllowedForExt } from "./openChoices";
import { actionForChoice } from "./resolveOpenAction";
import { OPEN_CHOICE, isHandlerChoice, type OpenAction, type OpenWithPrefs } from "./openWithTypes";

/** 宿主 `cloud_open_cached` 的动作（`handler:<token>` 与打开方式的抽象值同形）。 */
export const CLOUD_HOST_ACTION = {
  SYSTEM: "system",
  REVEAL: "reveal",
  NONE: "none",
  /** 应用内预览（PDF / 视频 / 音频）：宿主下载到缓存后返回 `previewUrl`。 */
  PREVIEW: "preview",
} as const;

export type CloudOpenFile = Pick<StorageObject, "uuid" | "name" | "mime_type" | "size_bytes"> &
  Partial<Pick<StorageObject, "object_kind">>;

export interface CloudDownloadPlan {
  kind: "download";
  /** 传给宿主的动作。 */
  hostAction: string;
  /** 宿主只下载时，前端拿到本机路径后再执行的动作。 */
  after?: OpenAction;
}

export type CloudOpenPlan = { kind: "preview" } | CloudDownloadPlan;

const DOC_OBJECT_KIND = "doc";

/** 用户是否为这个扩展名（或它的大类）改过打开方式。 */
function hasUserChoice(ext: string, prefs: OpenWithPrefs): boolean {
  const own = prefs.exts[ext];
  if (own && own !== OPEN_CHOICE.INHERIT && isChoiceAllowedForExt(ext, own)) return true;
  const category = prefs.categories[openCategoryOfExt(ext)];
  return !!category && isChoiceAllowedForExt(ext, category);
}

/** 下载后怎么打开；脚本与可执行类返回 null（不提供下载打开）。 */
export function cloudDownloadPlan(
  file: CloudOpenFile,
  prefs: OpenWithPrefs,
): CloudDownloadPlan | null {
  const ext = extension(file.name);
  if (fileHasTrait(ext, "dangerous")) return null;
  const choice = effectiveChoiceForExt(ext, prefs);
  if (isHandlerChoice(choice)) return { kind: "download", hostAction: choice };
  const action = actionForChoice(choice);
  switch (action.kind) {
    case "reveal":
      return { kind: "download", hostAction: CLOUD_HOST_ACTION.REVEAL };
    case "external":
    case "browser":
      return { kind: "download", hostAction: CLOUD_HOST_ACTION.NONE, after: action };
    default:
      return { kind: "download", hostAction: CLOUD_HOST_ACTION.SYSTEM };
  }
}

export function planCloudOpen(file: CloudOpenFile, prefs: OpenWithPrefs): CloudOpenPlan {
  if (file.object_kind === DOC_OBJECT_KIND) return { kind: "preview" };
  const ext = extension(file.name);
  const previewable = previewKind(file) !== "unsupported";
  const choice = effectiveChoiceForExt(ext, prefs);
  if (previewable && (choice === OPEN_CHOICE.APP || !hasUserChoice(ext, prefs))) {
    return { kind: "preview" };
  }
  return cloudDownloadPlan(file, prefs) ?? { kind: "preview" };
}
