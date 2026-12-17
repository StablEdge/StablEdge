/**
 * 图片类工具卡的纯函数：判定 + 从入参 / 产物里抠出图片路径。
 *
 * 工具本身的 wire 契约（`take_screenshot` / `browser(action=screenshot)` 返回
 * "路径: xxx" 文本，`view_image` / `analyze_images` 入参 `paths`，`analyze_image`
 * 入参 `path`）保持不变，前端只做解析——这样历史记录里已经落库的轮次也能直接以
 * 图片形式回放，不需要迁移。
 */
import {
  extractOutputPathLines,
  isImageFilePath,
} from "../../../features/chat/tool-output/outputImagePaths";
import type { MediaCaption } from "../../../features/media/viewer/mediaViewerTypes";
import { isLocalPath } from "../../../utils/localFileUrl";
import { TOOL_NAME_BROWSER } from "../constants";
import { extractJsonNumber, extractJsonString } from "./ToolCallCards";

export { isImageFilePath };

export const TOOL_NAME_TAKE_SCREENSHOT = "take_screenshot";
export const TOOL_NAME_VIEW_IMAGE = "view_image";
export const TOOL_NAME_ANALYZE_IMAGE = "analyze_image";
export const TOOL_NAME_ANALYZE_IMAGES = "analyze_images";
export const TOOL_NAME_CREATIVE_IMAGE = "creative_image";
/** 旧版拆分式浏览器截图工具名（历史记录里仍会出现）。 */
export const TOOL_NAME_BROWSER_SCREENSHOT_LEGACY = "browser_screenshot";
export const BROWSER_ACTION_SCREENSHOT = "screenshot";

/** 一行最多放几张缩略图；超出换行。 */
export const TOOL_IMAGE_GRID_MAX_COLUMNS = 4;

/** 截图类：产物是图片文件，本身就是"看图"的动作。 */
export function isScreenshotToolCall(toolName: string, input: string): boolean {
  if (toolName === TOOL_NAME_TAKE_SCREENSHOT) return true;
  if (toolName === TOOL_NAME_BROWSER_SCREENSHOT_LEGACY) return true;
  if (toolName === TOOL_NAME_BROWSER) {
    return extractJsonString(input, "action") === BROWSER_ACTION_SCREENSHOT;
  }
  return false;
}

/** 视觉分析类：产物是模型对图片的文字描述，图片来自入参。 */
export function isImageAnalysisToolCall(toolName: string): boolean {
  return toolName === TOOL_NAME_ANALYZE_IMAGE || toolName === TOOL_NAME_ANALYZE_IMAGES;
}

/** 生成类：参考图来自入参，生成结果路径来自工具产物。 */
export function isImageGenerationToolCall(toolName: string): boolean {
  return toolName === TOOL_NAME_CREATIVE_IMAGE;
}

/** 所有以图片为主体展示的工具调用。 */
export function isImageToolCall(toolName: string, input: string): boolean {
  return (
    toolName === TOOL_NAME_VIEW_IMAGE ||
    isImageGenerationToolCall(toolName) ||
    isImageAnalysisToolCall(toolName) ||
    isScreenshotToolCall(toolName, input)
  );
}

/**
 * 从（可能尚未拼全的流式）入参里读 `paths` 字符串数组：先整段 JSON.parse，失败则
 * 在 `"paths": [` 之后逐个抠已闭合的字符串字面量。
 */
export function extractJsonStringArray(input: string, key: string): string[] {
  if (!input) return [];
  try {
    const parsed = JSON.parse(input) as Record<string, unknown>;
    const value = parsed?.[key];
    if (Array.isArray(value)) {
      return value.filter((item): item is string => typeof item === "string");
    }
    if (typeof value === "string") return [value];
  } catch {
    // 流式入参未闭合，走正则兜底。
  }
  const start = input.search(new RegExp(`"${key}"\\s*:\\s*\\[`));
  if (start < 0) return [];
  const tail = input.slice(start).replace(new RegExp(`^"${key}"\\s*:\\s*\\[`), "");
  const end = tail.indexOf("]");
  const body = end >= 0 ? tail.slice(0, end) : tail;
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    try {
      out.push(JSON.parse(`"${m[1]}"`) as string);
    } catch {
      out.push(m[1]);
    }
  }
  return out;
}

/** `view_image` 产物里的 `1. <path> (123 bytes)` 行：只列通过校验的那部分。 */
function extractNumberedPathLines(output: string): string[] {
  const out: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const m = line.match(/^\s*\d+\.\s+(.+?)\s+\(\d+\s*bytes\)\s*$/);
    if (m) out.push(m[1]);
  }
  return out;
}

function dedupeImagePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of paths) {
    const path = raw.trim();
    if (!path || !isImageFilePath(path) || seen.has(path)) continue;
    seen.add(path);
    out.push(path);
  }
  return out;
}

/**
 * 解析一次图片类工具调用要展示的图片路径（去重、只留图片扩展名）。
 *
 * - 截图类：路径只在产物里（`路径: xxx`），执行中 / 失败时为空；
 * - `view_image`：产物到达后取"已通过校验"的清单，否则先按入参预览；
 * - `analyze_image(s)`：图片来自入参，产物是描述文字。
 */
export function extractToolImagePaths(toolName: string, input: string, output?: string): string[] {
  if (isImageGenerationToolCall(toolName)) {
    return dedupeImagePaths(output ? extractOutputPathLines(output) : []);
  }
  if (isScreenshotToolCall(toolName, input)) {
    return dedupeImagePaths(output ? extractOutputPathLines(output) : []);
  }
  if (toolName === TOOL_NAME_VIEW_IMAGE) {
    const fromOutput = output ? extractNumberedPathLines(output) : [];
    if (fromOutput.length > 0) return dedupeImagePaths(fromOutput);
    return dedupeImagePaths(extractJsonStringArray(input, "paths"));
  }
  if (toolName === TOOL_NAME_ANALYZE_IMAGES) {
    return dedupeImagePaths(extractJsonStringArray(input, "paths"));
  }
  if (toolName === TOOL_NAME_ANALYZE_IMAGE) {
    return dedupeImagePaths([extractJsonString(input, "path")]);
  }
  return [];
}

/**
 * 生图结果的说明（提示词 + 模型），只认 `creative_image`：两项都在工具入参里，
 * 随对话历史落库，所以旧对话也能读到。提示词为空时没有说明。
 * 对话卡与查看器的图组枚举（`collectThreadImages`）共用这一处。
 */
export function creativeImageCaption(toolName: string, input: string): MediaCaption | undefined {
  if (!isImageGenerationToolCall(toolName)) return undefined;
  const prompt = extractJsonString(input, "prompt");
  if (!prompt) return undefined;
  const model = extractJsonString(input, "model");
  return model ? { prompt, model } : { prompt };
}

/** 生图卡要的入参摘要：按 `count` / `aspect_ratio` 预先占位，提示词与模型悬停浮出。 */
export interface CreativeImageCardInfo {
  count: number;
  aspectRatio: string;
  prompt: string;
  model?: string;
}

/** 生图卡的入参摘要；非 `creative_image` 返回 undefined。提示词与模型取自 {@link creativeImageCaption}。 */
export function creativeImageCardInfo(
  toolName: string,
  input: string,
): CreativeImageCardInfo | undefined {
  if (!isImageGenerationToolCall(toolName)) return undefined;
  const caption = creativeImageCaption(toolName, input);
  return {
    count: extractJsonNumber(input, "count") ?? 1,
    aspectRatio: extractJsonString(input, "aspect_ratio"),
    prompt: caption?.prompt ?? "",
    ...(caption?.model ? { model: caption.model } : {}),
  };
}

export function imageFileName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function parentDir(path: string): string {
  return path.slice(0, path.length - imageFileName(path).length);
}

/** 失败的图都是本机文件且同在一个文件夹时，返回要在资源管理器里定位的那个文件；否则 null。 */
export function revealTargetOf(paths: string[]): string | null {
  if (paths.length === 0 || !paths.every(isLocalPath)) return null;
  const dir = parentDir(paths[0]);
  return paths.every((path) => parentDir(path) === dir) ? paths[0] : null;
}
