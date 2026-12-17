/**
 * 离开确认框的三个出口（保存 / 放弃 / 取消）。与拦截点分文件：这里要写编辑器 store，
 * 拦截点被 stores 引用，放在一起会成环。
 */
import { i18n } from "../../i18n";
import { markFileTabDirty } from "../../stores/editorFileDirty";
import { useSystemReminderStore } from "../system-reminders";
import {
  PLUGIN_EDITOR_LEAVE_SAVE_TIMEOUT_MS,
  PLUGIN_EDITOR_TOAST_ID_PREFIX,
  PLUGIN_EDITOR_TOAST_MS,
} from "./pluginEditorConstants";
import { takePluginLeave, usePluginEditorLeaveStore } from "./pluginEditorLeaveGuard";
import { requestPluginEditorSaveAndWait } from "./pluginEditorSaveChannel";

const SAVE_FAILED_TOAST_KIND = "save-failed:";

/** 取消：留在原标签，什么都不动。 */
export function cancelPluginLeave(): void {
  takePluginLeave();
}

/** 放弃：清掉未保存标记再执行原动作（插件里的修改随会话关闭丢弃）。 */
export function discardPluginLeave(): void {
  const pending = takePluginLeave();
  if (!pending) return;
  markFileTabDirty(pending.path, false);
  pending.proceed();
}

/**
 * 保存：走与 Ctrl+S 相同的转交路径（`editor.save_requested` → 插件 `saveDocument`），
 * 写回成功（bridge 已清脏标记）才执行原动作；失败或超时留在原标签并提示。
 */
export async function savePluginLeave(): Promise<boolean> {
  const pending = usePluginEditorLeaveStore.getState().pending;
  if (!pending || usePluginEditorLeaveStore.getState().saving) return false;
  usePluginEditorLeaveStore.setState({ saving: true });
  const ok = await requestPluginEditorSaveAndWait(
    pending.instanceId,
    PLUGIN_EDITOR_LEAVE_SAVE_TIMEOUT_MS,
  );
  usePluginEditorLeaveStore.setState({ saving: false });
  takePluginLeave();
  if (ok) {
    pending.proceed();
    return true;
  }
  useSystemReminderStore.getState().upsert({
    id: `${PLUGIN_EDITOR_TOAST_ID_PREFIX}${SAVE_FAILED_TOAST_KIND}${pending.path}`,
    tone: "warning",
    title: i18n.t("pluginEditor.leave.saveFailedTitle", { ns: "common" }),
    message: i18n.t("pluginEditor.leave.saveFailed", { ns: "common", name: pending.name }),
    autoDismissMs: PLUGIN_EDITOR_TOAST_MS,
  });
  return false;
}
