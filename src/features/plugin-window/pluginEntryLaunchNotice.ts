/**
 * 插件入口开窗失败时的全局提示，由 `openPluginEntry` 的 catch 统一调用（调用方不用各自处理）。
 *
 * - 宿主回 `PLUGIN_WINDOW_PERMISSION_DENIED`：提示到插件详情里授予权限；点提示落到能力页
 *   「已装载 › 插件」并高亮该插件（`requestAbilityFocus`，与技能卡「启用插件」同一入口）。
 *   宿主对 `ui.window`、网页窗口权限等都用这一个错误码，前端分不清是哪一项，文案只泛指窗口权限。
 * - 其它失败：提示稍后重试，不带动作。
 *
 * 不退回面板：launch=window 的插件没有面板（Q93）。
 *
 * 依赖都不回头引用 plugin-window / plugin-pages：系统提醒直接引 store 文件（不经
 * `system-reminders` 入口，那里的 Host 会带进 issues 模块），能力页定位请求与插件展示名都是叶子模块。
 */
import { PLUGIN_WORKSPACE_ERROR } from "../../generated/pluginWorkspaceProtocol";
import { getLocale, tWorkspace } from "../../i18n";
import { CommandError } from "../../platform/invoke";
import { requestAbilityFocus } from "../../stores/abilityFocusRequestStore";
import type { AvailablePluginWorkspace } from "../plugin-workspace/pluginWorkspaceCatalog";
import { pluginLabel } from "../plugin-workspace/pluginWorkspaceLabels";
import { useSystemReminderStore } from "../system-reminders/systemReminderStore";
import {
  PLUGIN_ENTRY_NOTICE_I18N_KEY,
  PLUGIN_ENTRY_NOTICE_ID_PREFIX,
  PLUGIN_ENTRY_NOTICE_MS,
} from "./constants";

const WINDOW_PERMISSION_DENIED = PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_PERMISSION_DENIED;

/** 宿主以窗口权限不足拒绝了开窗。 */
export function isWindowPermissionDenied(error: unknown): error is CommandError {
  return CommandError.is(error) && error.code === WINDOW_PERMISSION_DENIED;
}

/** 弹出开窗失败提示；同一插件再次失败时覆盖上一条并重新计时。 */
export function notifyPluginEntryWindowFailed(
  definition: AvailablePluginWorkspace,
  error: unknown,
): void {
  const plugin = pluginLabel(definition, getLocale());
  const denied = isWindowPermissionDenied(error);
  const pluginId = definition.pluginId;
  const messageKey = denied
    ? PLUGIN_ENTRY_NOTICE_I18N_KEY.PERMISSION_DENIED
    : PLUGIN_ENTRY_NOTICE_I18N_KEY.RETRY_LATER;
  useSystemReminderStore.getState().upsert({
    id: `${PLUGIN_ENTRY_NOTICE_ID_PREFIX}${pluginId}`,
    tone: "warning",
    title: tWorkspace(PLUGIN_ENTRY_NOTICE_I18N_KEY.TITLE, { plugin }),
    message: tWorkspace(messageKey),
    action: denied ? () => requestAbilityFocus("plugin", pluginId) : undefined,
    autoDismissMs: PLUGIN_ENTRY_NOTICE_MS,
  });
}
