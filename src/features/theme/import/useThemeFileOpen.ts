import { useEffect } from "react";
import { listenAppOpenRequestedInWindow } from "../../../platform/listen";
import { logger } from "../../../platform/log";
import { OPEN_REQUEST_KIND_THEME, themeApi } from "../api/themeApi";
import { useThemeImportStore } from "../store/themeImportStore";

/** 只取主题包这一类；插件包留给 `usePluginFileOpen`。 */
export async function takeThemeOpenRequests(): Promise<void> {
  try {
    const requests = await themeApi.takeOpenRequests();
    useThemeImportStore.getState().enqueue(requests.map((request) => request.path));
  } catch (error) {
    logger.warn("take theme file open requests failed", error);
  }
}

/**
 * 双击 `.sdt`（Windows 文件关联）→ 当前页面弹主题导入审阅框，不切页。
 *
 * 挂在主界面就绪之后（导入要账号作用域）：挂载时取一次冷启动带来的请求，宿主队列会一直
 * 留着它们；应用已在运行时宿主发 `app_open_requested`，是主题包这一类才再取。
 */
export function useThemeFileOpen(): void {
  useEffect(() => {
    void takeThemeOpenRequests();
    const off = listenAppOpenRequestedInWindow((request) => {
      if (request.kind === OPEN_REQUEST_KIND_THEME) void takeThemeOpenRequests();
    });
    return () => void off.then((unlisten) => unlisten());
  }, []);
}
