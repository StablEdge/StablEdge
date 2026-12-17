/**
 * 多窗口「对话归窗口」的前端 API（契约见 0.4.7 接口-B §4）：一个对话同一时间只在一个窗口里打开。
 *
 * 侧栏等界面只从这里引用。缓存与判断在叶子模块 `threadOwnersStore.ts`（store 层直接引它，
 * 免得经 chatStore 绕成环）；本文件要关本窗口的标签，所以引 chatStore，store 层不得引本文件。
 */
import { logger } from "../../platform/log";
import { openThreadWindow } from "../../platform/windowIdentity";
import { closeThreadTabsHere } from "./closeThreadTabs";
import { THREAD_OWNER_ERROR } from "./constants";
import { commandErrorCode, focusThreadOwnerWindow, threadOwnerWindow } from "./threadOwnersStore";

export {
  focusThreadOwnerWindow,
  threadOwnerWindow,
  useThreadOwnerWindow,
  useThreadOwnersStore,
} from "./threadOwnersStore";

/**
 * 在新窗口中打开。threadId=null → 新建空窗口（文件菜单用）。
 * - 对话在本窗口开着：移到新窗口，本窗口关掉它的标签（不触发空对话丢弃）。
 * - 对话已在别的窗口开着：不新开，改为把那个窗口切到前台（等同 focusThreadOwnerWindow）。
 * 成功（新开或已切过去）返回 true；失败只记日志、返回 false。
 */
export async function openThreadInNewWindow(threadId: string | null): Promise<boolean> {
  if (threadId && threadOwnerWindow(threadId)) return focusThreadOwnerWindow(threadId);
  try {
    await openThreadWindow(threadId);
  } catch (error) {
    if (threadId && commandErrorCode(error) === THREAD_OWNER_ERROR.IN_OTHER_WINDOW) {
      return focusThreadOwnerWindow(threadId);
    }
    logger.warn(`在新窗口中打开失败 thread=${threadId ?? "(空窗口)"}: ${String(error)}`);
    return false;
  }
  // 宿主已把登记移到新窗口；本窗口只摘标签，随后的 window_threads_sync 自然不再带它。
  if (threadId) closeThreadTabsHere(threadId);
  return true;
}
