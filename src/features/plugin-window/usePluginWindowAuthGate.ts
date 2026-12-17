import { useEffect } from "react";
import { logger } from "../../platform/log";
import { ownsPluginWindowAuthGate, setPluginWindowAuthGate } from "../../platform/pluginWindows";

/**
 * 主窗口按登录态切换插件窗口的登录闸门（用户 11-18 定：未登录时桌面上不出现任何插件窗口）。
 *
 * - `signedIn=false`：主窗口显示登录页或强制改密页，宿主关掉全部插件窗口。会话失效、被踢、
 *   设备冲突、跨窗口登出、页面重载后恢复失败这些路径不清账号身份，宿主自己感知不到，靠这里兜底；
 * - `signedIn=true`：进了主界面，宿主自己核对已登录后按常驻名单重开（不信这里的说法）。
 *
 * `ready=false`（启动中、恢复会话还没结束、连不上服务器）时不表态，免得把挂件关了又开。
 * 只有主窗口表态；其它窗口、单测与浏览器预览里什么都不做。
 */
export function usePluginWindowAuthGate(ready: boolean, signedIn: boolean): void {
  useEffect(() => {
    if (!ready || !ownsPluginWindowAuthGate()) return;
    setPluginWindowAuthGate(signedIn).catch((error: unknown) => {
      logger.warn("[plugin-window] auth gate update failed", error);
    });
  }, [ready, signedIn]);
}
