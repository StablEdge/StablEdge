/**
 * 本地 HTML 页面依赖的本地资源：`link[href]`、`script[src]`、`img[src]`、`source[src]`、
 * `video[poster]` 等相对引用（含 `../`），按页面所在目录解析成绝对路径。
 *
 * 用正则而不是 DOMParser：这里在纯逻辑层（store / 单测的 node 环境）运行，只需要拿到
 * 引用路径，不需要完整 DOM。远程地址、`data:`、锚点、站点根路径都不算本地依赖。
 */
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { parentDir, resolveLocalRef } from "../../../components/editor/previews/htmlInline";
import { diskPathKey } from "./diskPathKey";
import {
  HTML_DEPENDENCY_ATTR_RE,
  HTML_DEPENDENCY_SCAN_MAX_BYTES,
  HTML_DEPENDENCY_TAG_RE,
} from "./constants";

/** 从 HTML 文本解析本地依赖的绝对路径（去重，保持出现顺序）。 */
export function parseHtmlDependencies(html: string, htmlPath: string): string[] {
  const baseDir = parentDir(htmlPath);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of html.matchAll(HTML_DEPENDENCY_TAG_RE)) {
    for (const attr of tag[0].matchAll(HTML_DEPENDENCY_ATTR_RE)) {
      const ref = attr[1] ?? attr[2] ?? attr[3] ?? "";
      const local = resolveLocalRef(baseDir, ref);
      if (!local) continue;
      const key = diskPathKey(local);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(local);
    }
  }
  return out;
}

/**
 * 读盘解析页面依赖；读不到或文件过大时返回空（只看页面自身）。
 *
 * 只按字节上限读开头：`truncated` 为真说明文件超过上限，此时不扫描，
 * 免得半截页面解析出残缺的依赖表，也不把大文件整个带进 IPC。
 */
export async function readHtmlDependencies(htmlPath: string): Promise<string[]> {
  try {
    const head = await invokeCmd(CMD.FS_READ_TEXT_HEAD, {
      path: htmlPath,
      maxBytes: HTML_DEPENDENCY_SCAN_MAX_BYTES,
    });
    if (head.truncated) return [];
    return parseHtmlDependencies(head.text, htmlPath);
  } catch {
    return [];
  }
}
