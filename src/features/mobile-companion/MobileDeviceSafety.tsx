import { useTranslation } from "react-i18next";
import { clearMobileSafetyKey, setMobileDeviceSafetyAllowed } from "../../api/mobile";
import type { MobileDeviceView } from "../../generated/commands";

/**
 * 已配对设备行里的安全档设置：「允许此手机调整安全档」开关，打开后显示登记的审批密钥指纹（可清除）。
 *
 * 默认关：打开后这台手机才能改单个对话的安全档；放宽仍要手机刷脸签名。写入经面板的 `run`。
 */
export function MobileDeviceSafety({
  device,
  busy,
  run,
}: {
  device: MobileDeviceView;
  busy: boolean;
  run: (action: () => Promise<unknown>) => void;
}) {
  const { t } = useTranslation("kb");
  const deviceId = device.device_id;

  return (
    <>
      <label className="mt-1.5 flex w-fit cursor-pointer items-center gap-1.5 text-caption text-fg-secondary">
        <input
          type="checkbox"
          role="switch"
          data-testid="mobile-safety-allowed"
          checked={device.safety_allowed}
          disabled={busy}
          onChange={(event) => {
            const allowed = event.target.checked;
            run(() => setMobileDeviceSafetyAllowed(deviceId, allowed));
          }}
          className="h-3.5 w-3.5 accent-brand"
        />
        <span title={t("channel.mobile.safety.allowHint")}>{t("channel.mobile.safety.allow")}</span>
      </label>
      {device.safety_allowed && (
        <p
          data-testid="mobile-safety-key"
          className="mt-1 flex flex-wrap items-center gap-1.5 text-caption text-fg-muted"
        >
          {device.safety_key_fingerprint ? (
            <>
              <span className="font-mono">
                {t("channel.mobile.safetyKey.registered", {
                  fingerprint: device.safety_key_fingerprint,
                })}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => run(() => clearMobileSafetyKey(deviceId))}
                className="rounded-md px-1.5 py-0.5 font-medium text-brand hover:bg-surface-hover disabled:opacity-50"
              >
                {t("channel.mobile.safetyKey.clear")}
              </button>
            </>
          ) : (
            <span>{t("channel.mobile.safetyKey.none")}</span>
          )}
        </p>
      )}
    </>
  );
}
