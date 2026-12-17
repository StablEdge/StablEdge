/**
 * 宿主侧改了 UI 偏好时跟着刷新（方案 C 支10b N18）：纯终端 `settings.default_shell.set` 写完会广播
 * `ui_pref_changed {key, value}`，这里交给 `uiPreferencesStore.applyExternal` 只改内存，
 * 「设置 › 系统与插件 › 默认终端」等订阅了偏好的界面随之刷新。AppShell 挂一次。
 */
import { useEffect } from "react";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { scopedListen } from "../../platform/scopedListen";
import { isRecord } from "../../shared/text/payloadText";
import { useUiPreferences } from "../../stores/uiPreferencesStore";

export function useUiPrefExternalSync(): void {
  useEffect(
    () =>
      scopedListen(
        () =>
          listenHostEvent(EVENT.HOST.UI_PREF_CHANGED, (event) => {
            // 载荷缺失或 key / value 不是字符串时丢弃（前端空值审查 D1）。
            const payload: unknown = event.payload;
            if (!isRecord(payload)) return;
            const { key, value } = payload;
            if (typeof key !== "string" || typeof value !== "string") return;
            useUiPreferences.getState().applyExternal(key, value);
          }),
        "ui_pref_changed",
      ),
    [],
  );
}
