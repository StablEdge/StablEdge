/**
 * 四个独立窗口（插件窗口、截图框选、悬浮 IM、专注选择小窗）的整窗错误边界（前端空值审查 A4）。
 * 它们不走 AppShell，原来只有根边界：一处异常就整窗换成深色错误页——透明窗口上是一块黑底，
 * 截图框选更会留下一层关不掉的全屏遮罩。
 *
 * - 透明窗口（插件窗口、截图框选）：出错不画任何东西（守住 11-03 透明硬规则），记日志后自动关窗；
 *   截图框选先按「取消」通知宿主收掉整次截图（各屏的框选窗一起关），宿主不应答再自己关。
 * - 不透明小窗（专注选择）：本窗显示主题色错误面板，可重试或关闭。
 * - 悬浮 IM：外框和关闭按钮由内层边界保住（见 `ColleagueImWindowShell`），这里只兜外框本身出错，按透明窗处理。
 */
import type { ReactNode } from "react";
import { logger } from "../../platform/log";
import { closeCurrentWindow } from "../../platform/pluginWindows";
import { screenshotOverlayCancel } from "../../platform/screenshot";
import { RegionErrorBoundary } from "./RegionErrorBoundary";
import { RegionErrorPanel } from "./RegionErrorPanel";
import { ERROR_REGION, REGION_ERROR_LOG_PREFIX, type ErrorRegion } from "./regionErrorConstants";

function closeThisWindow() {
  void closeCurrentWindow().catch((error: unknown) => {
    logger.warn(`${REGION_ERROR_LOG_PREFIX} close window failed, falling back`, error);
    window.close();
  });
}

function cancelScreenshotAndClose() {
  void screenshotOverlayCancel().catch((error: unknown) => {
    logger.warn(`${REGION_ERROR_LOG_PREFIX} screenshot cancel failed, closing overlay`, error);
    window.close();
  });
}

function CloseOnErrorBoundary({
  region,
  close,
  children,
}: {
  region: ErrorRegion;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <RegionErrorBoundary region={region} fallback="silent" onError={close}>
      {children}
    </RegionErrorBoundary>
  );
}

export function PluginWindowBoundary({ children }: { children: ReactNode }) {
  return (
    <CloseOnErrorBoundary region={ERROR_REGION.WINDOW_PLUGIN} close={closeThisWindow}>
      {children}
    </CloseOnErrorBoundary>
  );
}

export function ScreenshotOverlayBoundary({ children }: { children: ReactNode }) {
  return (
    <CloseOnErrorBoundary
      region={ERROR_REGION.WINDOW_SCREENSHOT_OVERLAY}
      close={cancelScreenshotAndClose}
    >
      {children}
    </CloseOnErrorBoundary>
  );
}

export function ColleagueImWindowBoundary({ children }: { children: ReactNode }) {
  return (
    <CloseOnErrorBoundary region={ERROR_REGION.WINDOW_COLLEAGUE_IM} close={closeThisWindow}>
      {children}
    </CloseOnErrorBoundary>
  );
}

/** 专注选择小窗本来就是不透明的 `bg-app` 整窗：出错就在本窗显示错误面板。关窗宿主按取消算。 */
export function FocusPickWindowBoundary({ children }: { children: ReactNode }) {
  return (
    <RegionErrorBoundary
      region={ERROR_REGION.WINDOW_FOCUS_PICK}
      fallback={({ error, reset }) => (
        <div className="flex min-h-screen flex-col bg-app">
          <RegionErrorPanel error={error} onRetry={reset} onClose={closeThisWindow} />
        </div>
      )}
    >
      {children}
    </RegionErrorBoundary>
  );
}
