import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Pencil, Smartphone, X } from "../../shared/ui/icons";
import { renameMobileDevice, revokeMobileDevice } from "../../api/mobile";
import type { MobileDeviceView } from "../../generated/commands";
import { StatusTag } from "../../shared/ui/StatusTag";
import { RemoteControlConfirm } from "../remote-control/RemoteControlConfirm";
import {
  CHAT_BUTTON_GHOST_CLASS,
  RC_BRAND_CLASS,
  RC_INPUT_CLASS,
  RC_ROW_CLASS,
} from "../remote-control/remoteControlStyles";
import { MobileDeviceSafety } from "./MobileDeviceSafety";

const ICON = 14;

/** 已配对设备的一行：在线状态、安全验证、改名，移除要确认（稿「手机」）。 */
export function MobileDeviceRow({
  device,
  busy,
  run,
}: {
  device: MobileDeviceView;
  busy: boolean;
  /** 改名、解绑、安全档设置都经面板的 `run`（统一 busy / 报错 / 刷新）。 */
  run: (action: () => Promise<unknown>) => void;
}) {
  const { t, i18n } = useTranslation("kb");
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(device.name);
  const [confirming, setConfirming] = useState(false);
  const detail = [device.model, device.os].filter(Boolean).join(" · ");
  const lastSeen = new Date(device.last_seen_at * 1000).toLocaleString(i18n.language);

  return (
    <li className={`${RC_ROW_CLASS} items-start`}>
      <span className={`${RC_BRAND_CLASS} mt-0.5 h-8 w-8`}>
        <Smartphone size={16} />
      </span>
      <div className="min-w-0 flex-1">
        {editing ? (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim()) run(() => renameMobileDevice(device.device_id, name.trim()));
              setEditing(false);
            }}
          >
            <input
              autoFocus
              value={name}
              maxLength={40}
              aria-label={t("channel.mobile.rename")}
              onChange={(event) => setName(event.target.value)}
              className={RC_INPUT_CLASS}
            />
            <button
              type="submit"
              className="rounded-chat-tag p-1 text-fg-secondary hover:bg-chat-hover"
            >
              <Check size={ICON} />
            </button>
            <button
              type="button"
              onClick={() => {
                setName(device.name);
                setEditing(false);
              }}
              className="rounded-chat-tag p-1 text-fg-secondary hover:bg-chat-hover"
            >
              <X size={ICON} />
            </button>
          </form>
        ) : (
          <p className="flex items-center gap-2">
            <span className="truncate text-body font-medium text-fg">{device.name}</span>
            <StatusTag tone={device.online ? "ok" : "off"}>
              {t(device.online ? "channel.mobile.online" : "channel.mobile.statusOffline")}
            </StatusTag>
          </p>
        )}
        <p className="mt-0.5 truncate text-caption text-fg-muted">
          {[detail, device.online ? null : t("channel.mobile.lastSeen", { time: lastSeen })]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <MobileDeviceSafety device={device} busy={busy} run={run} />
      </div>
      {!editing && (
        <button
          type="button"
          disabled={busy}
          aria-label={t("channel.mobile.rename")}
          title={t("channel.mobile.rename")}
          onClick={() => setEditing(true)}
          className="rounded-chat-tag p-1.5 text-fg-muted transition-colors hover:bg-chat-hover hover:text-fg disabled:opacity-50"
        >
          <Pencil size={ICON} />
        </button>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={() => setConfirming(true)}
        className={`${CHAT_BUTTON_GHOST_CLASS} !text-danger`}
      >
        {t("channel.mobile.revoke")}
      </button>
      {confirming && (
        <RemoteControlConfirm
          danger
          title={t("channel.mobile.revokeTitle", { name: device.name })}
          body={<p>{t("channel.mobile.revokeBody")}</p>}
          confirmLabel={t("channel.mobile.revokeConfirm")}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            run(() => revokeMobileDevice(device.device_id));
          }}
        />
      )}
    </li>
  );
}
