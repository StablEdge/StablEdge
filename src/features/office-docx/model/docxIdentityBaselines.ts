/**
 * 每份基线字节当时用的 key（docxIdentity）：同一份字节再次解析时（撤销 / 重做把旧字节写回、接受拒绝前重新 inspect），
 * 用它当 assignDocxKeys 的 hint，key 和撤销栈里记下的 model 保持一致，不必清空撤销历史。
 *
 * 只在内存里，按文件分开；每个文件最多记撤销栈里可能出现的字节份数（每条至多前后两份，加当前基线），
 * 文件数与撤销栈同上限，按最近使用淘汰。命中后 assignDocxKeys 仍会核对块的种类与文字，记错了也只是重新发 key。
 */
import { DOCX_HISTORY_FILE_MAX, DOCX_HISTORY_LIMIT } from "../constants";
import type { DocxModel } from "./docxModel";

/** 撤销栈每条至多涉及前后两份字节。 */
const BYTE_VERSIONS_PER_ENTRY = 2;
/** 当前基线（可能还没进撤销栈）。 */
const CURRENT_BASELINES = 1;
const PER_FILE_MAX = DOCX_HISTORY_LIMIT * BYTE_VERSIONS_PER_ENTRY + CURRENT_BASELINES;

const baselines = new Map<string, Map<string, DocxModel>>();

/** data URL 的 base64 正文（前缀的 MIME 写法不同不算，与 sameDataUrlBytes 同口径）。 */
function payloadOf(dataUrl: string): string {
  return dataUrl.slice(dataUrl.indexOf(",") + 1);
}

function touch<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

/** 登记：path 的这份字节对应这个带 key 的 model（加载、换基线、恢复草稿时调）。 */
export function rememberDocxBaseline(path: string, dataUrl: string, model: DocxModel): void {
  const files = baselines.get(path) ?? new Map<string, DocxModel>();
  touch(files, payloadOf(dataUrl), model, PER_FILE_MAX);
  touch(baselines, path, files, DOCX_HISTORY_FILE_MAX);
}

/** 这份字节上次登记的 model（没登记过返回 null）。 */
export function docxBaselineFor(path: string, dataUrl: string): DocxModel | null {
  return baselines.get(path)?.get(payloadOf(dataUrl)) ?? null;
}

/** 测试用：清空登记。 */
export function resetDocxBaselines(): void {
  baselines.clear();
}
