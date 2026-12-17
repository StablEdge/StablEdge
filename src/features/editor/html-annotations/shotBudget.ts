/**
 * 注释截图的字节额度：一条消息里所有注释截图（按路径去重）的实际字节数加起来不超过
 * `HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES`，与注释来自哪个文件无关。
 *
 * 字节数来源：截图落盘后用 `fs_stat` 读文件大小并缓存（路径 → 字节）。读不到（文件没了、
 * 非桌面环境）时按单张上限 `HTML_ANNOTATION_SHOT_MAX_BYTES` 保守计——宿主保证单张不超过它，
 * 所以保守值永远不会让总量超限。
 *
 * - 保存前：`shotBytesUsed` 统计目标输入框已有截图（缺的先 stat），新截图加上去超额就不附。
 * - 发送时：`keptShotPaths` 按出现顺序装箱，装不下的截图从注释里去掉（见 `chatMarkers.ts`）。
 */
import {
  HTML_ANNOTATION_SHOT_MAX_BYTES,
  HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES,
} from "../../../generated/htmlAnnotationProtocol";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import type { HtmlAnnotation } from "./htmlAnnotationReference";

const bytesByPath = new Map<string, number>();

/** 宿主把单张截图压到上限以内仍超限（降质量重试后还是 TOO_LARGE）。 */
export class ShotTooLargeError extends Error {
  constructor() {
    super("html annotation screenshot too large");
    this.name = "ShotTooLargeError";
  }
}

/** 记下一张截图的字节数（截图刚落盘、或测试预置）。 */
export function rememberShotBytes(path: string, bytes: number): void {
  bytesByPath.set(path, bytes);
}

/** 清空缓存（测试用；文件被覆盖时也可调用）。 */
export function forgetShotBytes(): void {
  bytesByPath.clear();
}

/** 同步取字节数：没缓存按单张上限保守计。 */
export function cachedShotBytes(path: string): number {
  return bytesByPath.get(path) ?? HTML_ANNOTATION_SHOT_MAX_BYTES;
}

/** 读文件大小并缓存；读不到不缓存，按单张上限保守计。 */
export async function shotBytesOf(path: string): Promise<number> {
  const cached = bytesByPath.get(path);
  if (cached !== undefined) return cached;
  try {
    const meta = await invokeCmd(CMD.FS_STAT, { path });
    const bytes = Number(meta.size);
    if (!Number.isFinite(bytes) || bytes < 0) return HTML_ANNOTATION_SHOT_MAX_BYTES;
    bytesByPath.set(path, bytes);
    return bytes;
  } catch {
    return HTML_ANNOTATION_SHOT_MAX_BYTES;
  }
}

/** 注释里出现的截图路径（按出现顺序去重）。 */
export function shotPathsOf(annotations: readonly HtmlAnnotation[]): string[] {
  const paths = annotations.flatMap((annotation) =>
    annotation.screenshot ? [annotation.screenshot] : [],
  );
  return Array.from(new Set(paths));
}

/** 预先把没缓存的截图 stat 一遍，之后的同步计算就是实际字节。 */
export async function primeShotBytes(paths: readonly string[]): Promise<void> {
  await Promise.all(paths.map(shotBytesOf));
}

/** 这些注释已占用的截图字节（去重后实际字节之和）。 */
export async function shotBytesUsed(annotations: readonly HtmlAnnotation[]): Promise<number> {
  const sizes = await Promise.all(shotPathsOf(annotations).map(shotBytesOf));
  return sizes.reduce((sum, bytes) => sum + bytes, 0);
}

/** 已用 `used` 字节时再加 `bytes` 是否仍在整条消息的额度内。 */
export function fitsShotBudget(used: number, bytes: number): boolean {
  return used + bytes <= HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES;
}

/**
 * 发送时保留哪些截图：按出现顺序逐张装，装得下就留，装不下就跳过（后面更小的仍可装进去）。
 * 同步计算，用缓存的字节数（调用方先 `primeShotBytes`）。
 */
export function keptShotPaths(annotations: readonly HtmlAnnotation[]): Set<string> {
  const kept = new Set<string>();
  let used = 0;
  for (const path of shotPathsOf(annotations)) {
    const bytes = cachedShotBytes(path);
    if (!fitsShotBudget(used, bytes)) continue;
    used += bytes;
    kept.add(path);
  }
  return kept;
}
