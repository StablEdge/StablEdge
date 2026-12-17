/**
 * 打开方式的默认值与可选范围（方案 §3.1 表格与 §5 拍板结果）。
 */
import type { OpenCategory } from "../../components/editor/fileTypes";
import { OPEN_CHOICE, type OpenChoice } from "./openWithTypes";

/** UI 偏好键：打开方式设置（JSON，只存与默认值不同的项，只在本机保存）。 */
export const PREF_KEY_OPEN_WITH = "files.openWith";

/** 偏好结构版本；结构不兼容时整体作废回到默认。 */
export const OPEN_WITH_PREFS_VERSION = 1;

/** 提示自动消失时长。 */
export const OPEN_WITH_TOAST_MS = 6000;

/** 系统提醒 id 前缀（同一文件的同类提示只保留一条）。 */
export const OPEN_WITH_TOAST_ID_PREFIX = "open-with:";

/** 抽象选项的种类（`external` / `handler` 是一族带 id 的选项）。 */
export type OpenChoiceKind = "app" | "system" | "browser" | "reveal" | "external" | "handler";

export const DEFAULT_CHOICE_BY_CATEGORY: Readonly<Record<OpenCategory, OpenChoice>> = {
  text: OPEN_CHOICE.APP,
  markdown: OPEN_CHOICE.APP,
  tableText: OPEN_CHOICE.APP,
  web: OPEN_CHOICE.APP,
  image: OPEN_CHOICE.APP,
  pdf: OPEN_CHOICE.APP,
  office: OPEN_CHOICE.APP,
  legacyDocs: OPEN_CHOICE.SYSTEM,
  media: OPEN_CHOICE.SYSTEM,
  archive: OPEN_CHOICE.REVEAL,
  script: OPEN_CHOICE.APP,
  executable: OPEN_CHOICE.REVEAL,
  binaryData: OPEN_CHOICE.REVEAL,
};

/**
 * 各大类允许的选项种类（顺序即设置页 / 选择框里的展示顺序）。
 * 「选择其他应用…」（handler）在 P4 接入，脚本与可执行类永远没有。
 */
export const CHOICE_KINDS_BY_CATEGORY: Readonly<Record<OpenCategory, readonly OpenChoiceKind[]>> = {
  text: ["app", "external", "system", "handler"],
  markdown: ["app", "external", "system", "handler"],
  tableText: ["app", "external", "system", "handler"],
  web: ["app", "browser", "external", "system", "handler"],
  image: ["app", "system", "handler"],
  pdf: ["app", "system", "handler"],
  office: ["app", "external", "system", "handler"],
  legacyDocs: ["system", "external", "reveal", "handler"],
  // 「应用内」只对网页可播的视频生效（`allowedKindsForExt` 过滤），即媒体查看器。
  media: ["app", "system", "reveal", "handler"],
  archive: ["reveal", "system", "handler"],
  script: ["app", "external", "reveal"],
  executable: ["reveal"],
  binaryData: ["reveal", "system", "handler"],
};

/** 媒体大类（视频的「应用内」= 媒体查看器）。 */
export const MEDIA_CATEGORY: OpenCategory = "media";

/** 危险扩展名（宿主会拦截系统打开）去掉的选项种类。 */
export const DANGEROUS_EXCLUDED_KINDS: ReadonlySet<OpenChoiceKind> = new Set(["system", "handler"]);
