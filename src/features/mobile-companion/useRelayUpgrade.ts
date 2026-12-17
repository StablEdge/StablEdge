import { useEffect, useRef } from "react";
import type { MobilePairingCode } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { RELAY_STATE } from "./MobileRelayState";

/**
 * 出码时中转还没注册上（宿主最多等 `QR_RELAY_WAIT_MS`），码里没有 `r/i/j`：
 * 中转随后上线（`mobile_relay_state` → online）就用现有的刷新换一张带中转字段的码。
 * 手机正在用这张码配对时不换，免得打断。
 */
export function useRelayUpgrade(
  code: MobilePairingCode | null,
  used: boolean,
  refresh: () => Promise<void>,
) {
  const stale = useRef(false);
  useEffect(() => {
    stale.current = code !== null && code.relay_url === null && !used;
  }, [code, used]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenHostEvent(EVENT.HOST.MOBILE_RELAY_STATE, (event) => {
      if (event.payload.state === RELAY_STATE.ONLINE && stale.current) {
        stale.current = false;
        void refresh();
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refresh]);
}
