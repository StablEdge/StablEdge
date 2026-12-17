import { useEffect } from "react";
import { logger } from "../../platform/log";
import {
  canYieldPluginWindowTopmost,
  yieldPluginWindowTopmost,
} from "../../platform/pluginWindows";

const LOG_TAG = "[plugin-window-topmost]";

/**
 * 宿主安全弹窗打开期间让出插件窗口置顶（方案 §8），弹窗关闭（卸载或 `active=false`）
 * 时释放租约。只在主窗口生效；其它窗口与单测里不发命令。
 *
 * 取租约是异步的：卸载早于返回时，等租约到手后立即释放，不会漏放。宿主另有
 * 10 分钟租约过期与主窗口重载清零两道兜底。
 */
export function useYieldPluginWindowTopmost(active = true): void {
  useEffect(() => {
    if (!active || !canYieldPluginWindowTopmost()) return;
    const lease = yieldPluginWindowTopmost(true, null).catch((error: unknown) => {
      logger.warn(`${LOG_TAG} suspend failed`, { error: String(error) });
      return null;
    });
    return () => {
      void lease.then((granted) => {
        if (!granted) return;
        return yieldPluginWindowTopmost(false, granted).catch((error: unknown) => {
          logger.warn(`${LOG_TAG} release failed`, { error: String(error) });
        });
      });
    };
  }, [active]);
}
