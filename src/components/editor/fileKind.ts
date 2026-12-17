/**
 * 打开文件的分类（纯函数，供 editorStore 决定如何加载）。
 *
 * - `text`：按文本读取，进 Monaco 编辑；超 `MAX_EDITABLE_BYTES` 仍是 text 但只读。
 * - `image`：交给 `FS_READ_AS_DATA_URL` 渲染缩略/原图，不读文本。
 * - `pdf`：交给 `FS_READ_AS_DATA_URL`，使用 WebView 内置 PDF 阅读器。
 * - `office`：Office 文档，进入本地 Office 工作区（PPTX / DOCX / XLSX）。
 * - `unsupported`：其它二进制等本轮不支持，提示用系统应用打开。
 *
 * 扩展名归类来自 `fileTypes.ts` 注册表；未登记的扩展名按文本尝试。
 * 本身是文本的图片（`textSource`，如 svg）按文本读入：源码可编辑、走文本保存链路，
 * 渲染效果由「预览」视图给出（见 `previews/SvgPreview`）。宿主按扩展名推断 data URL 的
 * MIME，svg 不在其中会落成 octet-stream，WebView 不会把它当 SVG 解码。
 * 插件包（`.seplugin`）是二进制 zip，按文本读只会乱码，一律归 `unsupported`（兜底，
 * 正常入口已交给安装审阅）。主题包（`.sdt`）同理，正常入口交给主题导入审阅。
 */
import { MAX_DATA_URL_BYTES, MAX_EDITABLE_BYTES, MAX_OPENABLE_TEXT_BYTES } from "./constants";
import { isPluginPackagePath } from "../../features/plugin-file-open/pluginPackagePath";
import { isThemePackagePath } from "../../platform/themePackageDrop";
import { fileTypeOfExt, type FileTrait, type InAppKind } from "./fileTypes";

export type EditorFileKind = "text" | "image" | "pdf" | "office" | "unsupported";

const TEXT_SOURCE_TRAIT: FileTrait = "textSource";

const KIND_BY_IN_APP: Readonly<Record<InAppKind, EditorFileKind>> = {
  text: "text",
  image: "image",
  pdf: "pdf",
  office: "office",
  none: "unsupported",
};

/** 路径最后一段的扩展名（小写、不含点）；`.env` 这类点开头的文件名取点后部分。 */
export function extOf(path: string): string {
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export function isOfficeDocumentPath(path: string): boolean {
  return fileTypeOfExt(extOf(path))?.inApp === "office";
}

/** 由扩展名判定文件大类。 */
export function classifyFileKind(path: string): EditorFileKind {
  if (isPluginPackagePath(path) || isThemePackagePath(path)) return "unsupported";
  const spec = fileTypeOfExt(extOf(path));
  if (!spec) return "text";
  if (spec.traits.has(TEXT_SOURCE_TRAIT)) return "text";
  return KIND_BY_IN_APP[spec.inApp];
}

/** 文本文件是否因体量过大而强制只读。 */
export function isTooLargeToEdit(byteSize: number): boolean {
  return byteSize > MAX_EDITABLE_BYTES;
}

/** 该类型标签整文件读入的上限；不整文件读的类型返回 `null`。 */
export function openLimitBytes(kind: EditorFileKind): number | null {
  if (kind === "text") return MAX_OPENABLE_TEXT_BYTES;
  if (kind === "image" || kind === "pdf" || kind === "office") return MAX_DATA_URL_BYTES;
  return null;
}

/** 是否大到不能整文件读入（打开 / 恢复 / 重载都只显示占位）。 */
export function isTooLargeToOpen(kind: EditorFileKind, byteSize: number): boolean {
  const limit = openLimitBytes(kind);
  return limit !== null && byteSize > limit;
}
