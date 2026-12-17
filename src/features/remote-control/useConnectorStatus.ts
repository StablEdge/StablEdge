import { useCallback, useEffect, useState } from "react";
import { getConnectorStatus } from "../../api/channel";
import type { ConnectorStatus } from "../../generated/commands";
import { logger } from "../../platform/log";
import { useFocusedInterval } from "../../shared/hooks/useFocusedInterval";

/** 与旧设置页「远端控制」一致：窗口有焦点时每 8 秒刷一次。 */
export const CONNECTOR_STATUS_POLL_MS = 8000;

/** 连接器全局状态：一级页状态条与设置 › 接入共用。 */
export function useConnectorStatus() {
  const [status, setStatus] = useState<ConnectorStatus | null>(null);
  const refresh = useCallback(() => {
    getConnectorStatus()
      .then(setStatus)
      .catch((reason: unknown) => logger.error("[remote-control] status failed", reason));
  }, []);
  useEffect(refresh, [refresh]);
  useFocusedInterval(refresh, CONNECTOR_STATUS_POLL_MS);
  return { status, setStatus, refresh };
}
