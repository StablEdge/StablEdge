/**
 * SVG 预览的来源：编辑缓冲区里的源码 → `image/svg+xml` 的 blob 地址。
 *
 * 只交给 `<img>` 显示：图片上下文里的 SVG 不执行脚本、不加载外部资源，
 * 不把源码内联进 DOM（那样 `<script>` / 事件属性会在应用页面里运行）。
 */
import { extOf } from "../fileKind";

export const SVG_MIME = "image/svg+xml";
const SVG_EXT = "svg";

/** 按扩展名判断是否 SVG（编辑器标签路径与云盘虚拟路径都适用）。 */
export function isSvgPath(path: string): boolean {
  return extOf(path) === SVG_EXT;
}

/** 生成可撤销的 blob 地址；调用方负责 `URL.revokeObjectURL`。 */
export function svgBlobUrl(content: string): string {
  return URL.createObjectURL(new Blob([content], { type: SVG_MIME }));
}
