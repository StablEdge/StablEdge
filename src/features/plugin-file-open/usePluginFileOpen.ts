import { useEffect } from "react";
import { CMD } from "../../platform/commands";
import { invokeCommand } from "../../platform/invoke";
import { listenAppOpenRequestedInWindow, type AppOpenRequestPayload } from "../../platform/listen";
import { logger } from "../../platform/log";
import { usePluginFileOpenStore } from "./pluginFileOpenStore";

/** 宿主打开请求里插件包这一类的 `kind`（`commands::file_open::OpenRequestKind::Plugin`）。 */
export const OPEN_REQUEST_KIND_PLUGIN = "plugin";

/** 只取插件包这一类；主题包（`.sdt`）留在宿主队列里，由主题导入入口自己来取。 */
export async function takePluginOpenRequests(): Promise<void> {
  try {
    const requests = await invokeCommand<AppOpenRequestPayload[]>(CMD.APP_TAKE_OPEN_REQUESTS, {
      kind: OPEN_REQUEST_KIND_PLUGIN,
    });
    usePluginFileOpenStore.getState().enqueue(requests.map((request) => request.path));
  } catch (error) {
    logger.warn("take plugin file open requests failed", error);
  }
}

/**
 * 双击 `.seplugin`（Windows 文件关联）→ 当前页面直接弹插件安装审阅框
 * （`PluginFileInstallHost`），不切页。
 *
 * 冷启动挂载时取一次（宿主那时才读启动参数）；应用已在运行时宿主发
 * `app_open_requested`，是插件包这一类才再取。
 */
export function usePluginFileOpen(): void {
  useEffect(() => {
    void takePluginOpenRequests();
    const off = listenAppOpenRequestedInWindow((request) => {
      if (request.kind === OPEN_REQUEST_KIND_PLUGIN) void takePluginOpenRequests();
    });
    return () => void off.then((unlisten) => unlisten());
  }, []);
}
