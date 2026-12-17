import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  getAutostartStatus,
  setAutostartEnabled,
  type AutostartStatus,
} from "../../../../platform/autostart";
import { SettingsToggleRow } from "../../ui/SettingsRows";
import { SettingsLoadFailed } from "../../ui/SettingsLoadFailed";
import { SETTINGS_INITIATOR } from "../../../../platform/settingsEvents";
import { SETTINGS_SECTION, subscribeSettingsChanged } from "../../useSettingsChanged";

/**
 * 开机启动开关：状态以宿主读到的注册表为准（安装器也会写同一项）。
 * 切换先乐观更新，失败回滚并经 `onError` 提示；平台不支持时不渲染。
 * 读失败时不显示一个不可信的开关，但也不整行消失：说明读不到并给「重试」。
 *
 * 和纯终端宿主的开机自启互斥（方案 C 支10b N22）：这里打开时宿主顺带关掉那一项（`otherDisabled`），
 * 说明里提示一句；那一项开着（`otherEnabled`）时也提示一句。
 */
export function AutostartRow({ onError }: { onError: (message: string) => void }) {
  const { t } = useTranslation("settings");
  const [status, setStatus] = useState<AutostartStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  // 终端宿主打开自己的自启时会顺带关掉这一项（settings_changed{section: "autostart"}）：重读。
  // 本页自己切换发起的不重读：写入应答里的 otherDisabled 提示重读后就没了。
  useEffect(
    () =>
      subscribeSettingsChanged([SETTINGS_SECTION.AUTOSTART], (payload) => {
        if (payload.initiator !== SETTINGS_INITIATOR.DESKTOP) retry();
      }),
    [retry],
  );

  useEffect(() => {
    let disposed = false;
    setLoadError(null);
    void getAutostartStatus()
      .then((value) => {
        if (!disposed) setStatus(value);
      })
      .catch((e: unknown) => {
        if (!disposed) setLoadError(String(e));
      });
    return () => {
      disposed = true;
    };
  }, [attempt]);

  if (loadError && !status) return <SettingsLoadFailed error={loadError} onRetry={retry} />;
  if (!status?.supported) return null;

  const toggle = async (next: boolean) => {
    const previous = status;
    setStatus({ ...previous, enabled: next });
    setSaving(true);
    try {
      setStatus(await setAutostartEnabled(next));
    } catch (e) {
      setStatus(previous);
      onError(t("system.autostart.saveFailed", { error: String(e) }));
    } finally {
      setSaving(false);
    }
  };

  const note = status.otherDisabled
    ? t("system.autostart.terminalHostDisabled")
    : status.otherEnabled
      ? t("system.autostart.terminalHostEnabled")
      : null;

  return (
    <SettingsToggleRow
      title={t("system.autostart.title")}
      description={
        note ? (
          <>
            {t("system.autostart.desc")}
            <span className="block">{note}</span>
          </>
        ) : (
          t("system.autostart.desc")
        )
      }
      checked={status.enabled}
      disabled={saving}
      onChange={(next) => void toggle(next)}
    />
  );
}
