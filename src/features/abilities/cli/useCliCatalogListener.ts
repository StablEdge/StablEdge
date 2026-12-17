import { useEffect } from "react";
import { EVENT } from "../../../platform/events";
import { listenHostEvent } from "../../../platform/listen";

/**
 * 订阅 `cli_catalog_changed`：宿主每次写登记表后广播，收到就重读，不依赖 payload（W4a 契约 §3）。
 * CLI 页和「已装载 › 全部」的 CLI 区块共用。
 */
export function useCliCatalogListener(reload: () => void): void {
  useEffect(() => {
    const pending = listenHostEvent(EVENT.HOST.CLI_CATALOG_CHANGED, () => {
      reload();
    });
    return () => {
      void pending.then((unlisten) => unlisten());
    };
  }, [reload]);
}
