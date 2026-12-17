import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";
import { invokeCommand } from "../../platform/invoke";
import { listenHostEvent } from "../../platform/listen";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  OFFICE_UNSAVED_CHOICE,
  confirmUnsavedChanges,
} from "../../features/office-save/officeUnsavedGuard";
import {
  PREF_KEY_CLOSE_BEHAVIOR,
  performCloseAction,
  resolveCloseBehavior,
  type CloseBehavior,
} from "./closeBehavior";
import { claimMainCloseRequests } from "./mainCloseFallback";
import { answerTrayExitWithConfirm } from "./trayExitConfirm";

/**
 * 主窗口关闭流程：标题栏 × 与系统关闭（任务栏「关闭窗口」/ Alt+F4）共用。
 *
 * 系统关闭由宿主拦截：「托盘」宿主直接执行，「询问」与非岛形态的「退出」发
 * `main_close_requested` 交给这里（见 `src-tauri/src/commands/window_close_policy.rs`）。
 * 任何要退出进程的路径先检查编辑器里的未保存修改（Office 与文本类文件；保存 / 不保存 / 取消）；
 * 收托盘不丢数据，不拦。托盘菜单「退出」发 `tray_exit_requested`，这里用同一个确认框回话（见 `trayExit`）。
 * `enabled` 只在主窗口为真：`listenHostEvent` 注册的是 Any 目标，其它工作区窗口也会收到。
 */
/** 退出前的未保存检查；收托盘直接放行。 */
async function allowExit(action: Exclude<CloseBehavior, "ask">): Promise<boolean> {
  if (action !== "exit") return true;
  return (await confirmUnsavedChanges()) !== OFFICE_UNSAVED_CHOICE.CANCELLED;
}

export function useMainWindowClose(enabled: boolean) {
  const { t } = useTranslation("shell");
  const setPref = useUiPreferences((s) => s.set);
  const [dialogOpen, setDialogOpen] = useState(false);
  const trayLabels = useCallback(
    () => ({ show: t("tray.show"), hide: t("tray.hide"), exit: t("tray.exit") }),
    [t],
  );

  const request = useCallback(() => {
    const behavior = resolveCloseBehavior(useUiPreferences.getState().values);
    if (behavior === "ask") {
      setDialogOpen(true);
      return;
    }
    void (async () => {
      if (!(await allowExit(behavior))) return;
      await performCloseAction(behavior, trayLabels());
    })();
  }, [trayLabels]);

  // 仍按前端内存偏好再判一次：偏好刚改、防抖还没落盘时宿主读到的可能是旧值。
  useEffect(() => {
    if (!enabled) return;
    const release = claimMainCloseRequests();
    const off = listenHostEvent(EVENT.HOST.MAIN_CLOSE_REQUESTED, request);
    const offTray = listenHostEvent(EVENT.HOST.TRAY_EXIT_REQUESTED, (event) => {
      void answerTrayExitWithConfirm(event.payload);
    });
    return () => {
      release();
      void off.then((unlisten) => unlisten());
      void offTray.then((unlisten) => unlisten());
    };
  }, [enabled, request]);

  const choose = useCallback(
    (action: Exclude<CloseBehavior, "ask">, remember: boolean) => {
      setDialogOpen(false);
      void (async () => {
        // 先问未保存修改：取消时不落盘「记住」偏好，也不退出。
        if (!(await allowExit(action))) return;
        // 「退出」会立刻结束进程，UI 偏好的防抖落盘来不及触发，导致下次仍弹窗。
        // 记住选择时先同步落盘（await），再执行关闭动作。
        if (remember) {
          setPref(PREF_KEY_CLOSE_BEHAVIOR, action);
          try {
            await invokeCommand<void>(CMD.UI_PREF_SET, {
              key: PREF_KEY_CLOSE_BEHAVIOR,
              value: action,
              scopeToken: requireAccountScopeToken(),
            });
          } catch {
            // 落盘失败不阻断关闭动作，仅内存偏好生效本次会话。
          }
        }
        await performCloseAction(action, trayLabels());
      })();
    },
    [setPref, trayLabels],
  );

  const cancel = useCallback(() => setDialogOpen(false), []);

  return { dialogOpen, request, choose, cancel };
}
