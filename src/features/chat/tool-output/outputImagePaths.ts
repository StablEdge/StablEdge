/**
 * 从工具结果原文里认出图片路径的纯函数（无界面依赖，store 层也能直接用）。
 *
 * 截图、生图、产出物登记的结果都用 `路径: <path>` 行交代文件位置（sidecar
 * `screenshot_tool` / `creative_image_output` / `artifact_constants.ARTIFACT_MSG_RECORDED`），
 * 前端只解析文本，已经落库的历史轮次不用迁移也能出图。
 */
import { fileHasTrait } from "../../../components/editor/fileTypes";

/** 结果文本里交代文件位置的一行；全角冒号也认。 */
const OUTPUT_PATH_LINE = /^\s*路径\s*[:：]\s*(.+?)\s*$/;
/** 路径末尾的查询串 / 锚点，判扩展名前去掉。 */
const PATH_QUERY_SUFFIX = /[?#].*$/;
const EXTENSION_SEPARATOR = ".";

export function isImageFilePath(path: string): boolean {
  const cleaned = path.trim().replace(PATH_QUERY_SUFFIX, "");
  const dot = cleaned.lastIndexOf(EXTENSION_SEPARATOR);
  if (dot < 0) return false;
  // modelViewable 与 sidecar `view_image_constants.IMAGE_FILE_EXTENSIONS` 对齐。
  return fileHasTrait(cleaned.slice(dot + 1), "modelViewable");
}

/** 结果文本里所有 `路径: <path>` 行的路径（截图每块显示器一行），不判断扩展名。 */
export function extractOutputPathLines(output: string): string[] {
  const out: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const m = line.match(OUTPUT_PATH_LINE);
    if (m) out.push(m[1]);
  }
  return out;
}

/** 结果文本里 `路径:` 行中的图片路径：去掉首尾空白、按原样去重、只留图片扩展名。 */
export function extractOutputImagePaths(output: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of extractOutputPathLines(output)) {
    const path = raw.trim();
    if (!path || !isImageFilePath(path) || seen.has(path)) continue;
    seen.add(path);
    out.push(path);
  }
  return out;
}
