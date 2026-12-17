import { useEffect } from "react";
import { clientPointFromTauriPosition } from "../../../platform/dragPosition";
import { TAURI_EVENT } from "../../../platform/events";
import { listenTauriEvent } from "../../../platform/listen";
import { logger } from "../../../platform/log";
import { claimedThemePackagePaths } from "../../../platform/themePackageDrop";
import { useThemeImportStore } from "../store/themeImportStore";

/**
 * 从资源管理器把 `.sdt` 拖进窗口：落在聊天输入卡片里仍是附件（输入框自己接）；落在别处
 * 由这里认领，排进导入队列弹审阅框。认领规则与输入框的剔除共用 `platform/themePackageDrop`。
 */
export function useThemeFileDrop(): void {
  useEffect(() => {
    let mounted = true;
    let unlisten: (() => void) | null = null;
    listenTauriEvent(TAURI_EVENT.DRAG_DROP, (event) => {
      if (!mounted) return;
      const paths = event.payload?.paths;
      if (!Array.isArray(paths) || paths.length === 0) return;
      const point = clientPointFromTauriPosition(event.payload?.position);
      const claimed = claimedThemePackagePaths(paths, point);
      if (claimed.length > 0) useThemeImportStore.getState().enqueue(claimed);
    })
      .then((fn) => {
        if (mounted) unlisten = fn;
        else fn();
      })
      .catch((error) => logger.warn("subscribe theme file drop failed", error));
    return () => {
      mounted = false;
      unlisten?.();
    };
  }, []);
}
