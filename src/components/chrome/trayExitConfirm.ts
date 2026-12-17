import {
  OFFICE_UNSAVED_CHOICE,
  confirmUnsavedChanges,
  pendingUnsavedPaths,
  useOfficeUnsavedGuardStore,
} from "../../features/office-save/officeUnsavedGuard";
import { TRAY_EXIT_RESPONSE, respondTrayExit } from "./trayExit";

/**
 * 托盘「退出」，有确认框的界面（`AppLayout` 里的 `useMainWindowClose`）：没有未保存的文件就
 * 直接放行；有就先告诉宿主在等用户，再弹「保存 / 不保存 / 取消」，按用户的选择回话。
 */
export async function answerTrayExitWithConfirm(requestId: number): Promise<void> {
  // 已有确认框开着（关标签或上一次托盘退出）：只让宿主停表等着，不另弹；用户处理完再点一次退出。
  if (useOfficeUnsavedGuardStore.getState().pending) {
    await respondTrayExit(requestId, TRAY_EXIT_RESPONSE.WAITING);
    return;
  }
  const unsaved = await pendingUnsavedPaths();
  if (unsaved.length === 0) {
    await respondTrayExit(requestId, TRAY_EXIT_RESPONSE.EXIT);
    return;
  }
  await respondTrayExit(requestId, TRAY_EXIT_RESPONSE.WAITING);
  const choice = await confirmUnsavedChanges();
  const cancelled = choice === OFFICE_UNSAVED_CHOICE.CANCELLED;
  await respondTrayExit(requestId, cancelled ? TRAY_EXIT_RESPONSE.CANCEL : TRAY_EXIT_RESPONSE.EXIT);
}
