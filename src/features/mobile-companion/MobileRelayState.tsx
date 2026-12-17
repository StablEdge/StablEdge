import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getMobileRelayState, getMobileRelayUrl, setMobileRelayEnabled } from "../../api/mobile";
import type { MobileRelayState as RelayState } from "../../generated/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { Switch } from "../../shared/ui/Switch";

/** 宿主 `MobileRelayState` 的具名常量（取值由 codegen 类型约束）。 */
export const RELAY_STATE = {
  DISABLED: "disabled",
  CONNECTING: "connecting",
  ONLINE: "online",
  BACKOFF: "backoff",
  REVOKED: "revoked",
  ERROR: "error",
} as const satisfies Record<string, RelayState>;

const STATE_TEXT_KEY = {
  [RELAY_STATE.DISABLED]: "channel.mobile.relayState.disabled",
  [RELAY_STATE.CONNECTING]: "channel.mobile.relayState.connecting",
  [RELAY_STATE.ONLINE]: "channel.mobile.relayState.online",
  [RELAY_STATE.BACKOFF]: "channel.mobile.relayState.backoff",
  [RELAY_STATE.REVOKED]: "channel.mobile.relayState.revoked",
  [RELAY_STATE.ERROR]: "channel.mobile.relayState.error",
} as const satisfies Record<RelayState, string>;

const DOT_CLASS = {
  [RELAY_STATE.DISABLED]: "bg-fg-subtle",
  [RELAY_STATE.CONNECTING]: "bg-brand",
  // 「雾」只有三色：在跑 / 等你蓝，失败红，其余（含正常）灰。
  [RELAY_STATE.ONLINE]: "bg-fg-muted",
  [RELAY_STATE.BACKOFF]: "bg-brand",
  [RELAY_STATE.REVOKED]: "bg-brand",
  [RELAY_STATE.ERROR]: "bg-danger",
} as const satisfies Record<RelayState, string>;

/**
 * 远端控制 › 手机：中转控制连接的一行状态（docs/events.md §2.31 `mobile_relay_state`、§5.3）。
 * 先 listen 再补读快照，避免冷启动漏掉事件。行尾 Switch 单独开关中转（默认开）：
 * 关闭只断开控制连接、不作废 rv，重新打开已配对手机不用重新配对。
 */
export function MobileRelayState() {
  const { t } = useTranslation("kb");
  const [state, setState] = useState<RelayState | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let disposed = false;
    getMobileRelayUrl()
      .then((relay) => {
        if (!disposed) setEnabled(relay.enabled);
      })
      .catch((reason) => logger.warn("[mobile] relay switch failed", reason));
    return () => {
      disposed = true;
    };
  }, []);

  const toggle = (next: boolean) => {
    setSaving(true);
    setMobileRelayEnabled(next)
      .then((relay) => setEnabled(relay.enabled))
      .catch((reason) => logger.warn("[mobile] relay toggle failed", reason))
      .finally(() => setSaving(false));
  };

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let live = false;
    void listenHostEvent(EVENT.HOST.MOBILE_RELAY_STATE, (event) => {
      live = true;
      setState(event.payload.state);
      setCode(event.payload.code);
    }).then((fn) => {
      if (disposed) {
        fn();
        return;
      }
      unlisten = fn;
      getMobileRelayState()
        .then((snapshot) => {
          if (disposed || live) return;
          setState(snapshot.state);
          setCode(snapshot.code);
        })
        .catch((reason) => logger.warn("[mobile] relay state failed", reason));
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  if (!state) return null;
  // 被中转封禁不是「地址不对」，单独给一句（总对齐稿 v0.3 §14.3）。
  const textKey =
    code === ERROR_CODE.MOBILE_RELAY_BANNED
      ? "channel.mobile.relayState.banned"
      : STATE_TEXT_KEY[state];
  return (
    <p
      className="flex items-center gap-2 px-1 text-caption text-fg-muted"
      title={code ?? undefined}
    >
      <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${DOT_CLASS[state]}`} />
      <span className="font-medium text-fg-secondary">{t("channel.mobile.relayState.label")}</span>
      <span className="min-w-0 flex-1 truncate">{t(textKey)}</span>
      {enabled !== null && (
        <Switch
          size="sm"
          checked={enabled}
          disabled={saving}
          ariaLabel={t("channel.mobile.relayState.toggle")}
          onChange={toggle}
        />
      )}
    </p>
  );
}
