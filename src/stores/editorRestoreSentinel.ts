/**
 * 编辑器会话恢复哨兵（崩溃保护第二层）。
 *
 * 恢复开始、加载任何文件内容之前写入 `PREF_KEY_EDITOR_SESSION_RESTORING`，恢复完成后再
 * 稳定运行 `EDITOR_RESTORE_STABLE_MS` 才清掉。只在"恢复完成"时清不够：事故里进程是在
 * 读完内容之后、WebView2 复制和 Monaco 渲染阶段崩的。下次启动读到旧哨兵，说明上次恢复
 * 中途进程退出，本次进入安全模式，文件标签一律不自动加载。
 *
 * 哨兵是辅助通道：读写失败只记 warn，绝不阻断恢复；拿不到账号作用域令牌（写偏好的前提）
 * 时整段跳过。
 */
import { captureAccountScopeToken, type AccountScopeToken } from "../platform/accountScope";
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { logger } from "../platform/log";
import {
  EDITOR_RESTORE_SENTINEL_CLEARED,
  EDITOR_RESTORE_STABLE_MS,
  PREF_KEY_EDITOR_SESSION_RESTORING,
} from "../components/editor/constants";
import { errMsg } from "./editorPersistence";

/** 写入偏好库的哨兵内容。 */
export interface RestoreSentinel {
  startedAt: number;
  active: string | null;
}

/** `armRestoreSentinel` 的结果：是否进入安全模式，以及稳定期后清哨兵要用的令牌。 */
export interface RestoreSentinelState {
  safeMode: boolean;
  scopeToken: AccountScopeToken | null;
}

let _clearTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 读旧哨兵并写入本次哨兵。必须在加载任何文件内容之前 `await`：写入没落盘就开始读文件，
 * 这次崩了下次也发现不了。
 */
export async function armRestoreSentinel(active: string | null): Promise<RestoreSentinelState> {
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return { safeMode: false, scopeToken: null };
  let safeMode = false;
  try {
    const previous = await invokeCmd(CMD.UI_PREF_GET, { key: PREF_KEY_EDITOR_SESSION_RESTORING });
    safeMode = typeof previous === "string" && previous !== EDITOR_RESTORE_SENTINEL_CLEARED;
  } catch (e) {
    logger.warn(`读取编辑器恢复哨兵失败: ${errMsg(e)}`);
  }
  const sentinel: RestoreSentinel = { startedAt: Date.now(), active };
  try {
    await invokeCmd(CMD.UI_PREF_SET, {
      key: PREF_KEY_EDITOR_SESSION_RESTORING,
      value: JSON.stringify(sentinel),
      scopeToken,
    });
  } catch (e) {
    logger.warn(`写入编辑器恢复哨兵失败: ${errMsg(e)}`);
  }
  return { safeMode, scopeToken };
}

/** 恢复完成后等稳定期再清哨兵；期间进程退出（崩溃或关窗）则哨兵保留，下次进安全模式。 */
export function scheduleRestoreSentinelClear(scopeToken: AccountScopeToken): void {
  if (_clearTimer) clearTimeout(_clearTimer);
  _clearTimer = setTimeout(() => {
    _clearTimer = null;
    invokeCmd(CMD.UI_PREF_SET, {
      key: PREF_KEY_EDITOR_SESSION_RESTORING,
      value: EDITOR_RESTORE_SENTINEL_CLEARED,
      scopeToken,
    }).catch((e) => logger.warn(`清除编辑器恢复哨兵失败: ${errMsg(e)}`));
  }, EDITOR_RESTORE_STABLE_MS);
}

/** 仅供测试：取消未触发的清除定时器。 */
export function __resetRestoreSentinelForTests(): void {
  if (_clearTimer) clearTimeout(_clearTimer);
  _clearTimer = null;
}
