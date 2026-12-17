/**
 * UB / DAB 响应头 `X-StableEdge-Revisions` 的前端转交（宿主统一同步的版本号来源之一）。
 *
 * 额度、DAB 非流式等走 `apiClient` 的请求由前端发出，宿主看不到它们的响应头；这里在
 * `AuthManagerRefresh.responseWithRetry` 拿到成功响应后读头，交给宿主 `sync_note_revisions`
 * （按本机触发处理，不加随机等待）。解析、域白名单与「只排队更新的版本号」都在宿主；
 * 前端只做一件事：同一个头值不重复发 IPC，连续对话时版本号不变就零开销。
 */
import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";
import { logger } from "../platform/log";

/** 与 `src-tauri/src/sync/constants.rs::REVISIONS_HEADER` 一致（HTTP 头名大小写不敏感）。 */
export const REVISIONS_HEADER = "x-stableedge-revisions";

const ITEM_SEPARATOR = ",";
const KEY_VALUE_SEPARATOR = "=";
const PARAMETER_SEPARATOR = ";";

let lastForwarded: string | null = null;

/** 把 RFC 8941 字典风格的头值拆成 `{domain: revision}`，只留正整数；域白名单由宿主把关。 */
export function parseRevisionsHeader(value: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of value.split(ITEM_SEPARATOR)) {
    const at = item.indexOf(KEY_VALUE_SEPARATOR);
    if (at <= 0) continue;
    const key = item.slice(0, at).trim();
    const raw =
      item
        .slice(at + 1)
        .split(PARAMETER_SEPARATOR)[0]
        ?.trim() ?? "";
    if (!/^\d+$/.test(raw)) continue;
    const revision = Number(raw);
    if (!key || !Number.isSafeInteger(revision) || revision <= 0) continue;
    out[key] = Math.max(out[key] ?? 0, revision);
  }
  return out;
}

/** 成功响应带了版本号头就转交宿主；返回是否发起了 IPC。 */
export function forwardResponseRevisions(response: Response): boolean {
  const value = response.headers.get(REVISIONS_HEADER);
  if (!value || value === lastForwarded) return false;
  const revisions = parseRevisionsHeader(value);
  if (Object.keys(revisions).length === 0) return false;
  lastForwarded = value;
  void invokeCmd(CMD.SYNC_NOTE_REVISIONS, { revisions, skillCatalogRevision: null }).catch(
    (error: unknown) => {
      // 失败时允许同一个值下次再发。
      lastForwarded = null;
      logger.warn("forward revisions header failed:", error);
    },
  );
  return true;
}

/** 账号 / 企业切换：清掉去重记录，新作用域里同一个头值也要再告诉宿主一次。 */
export function resetForwardedRevisions(): void {
  lastForwarded = null;
}
