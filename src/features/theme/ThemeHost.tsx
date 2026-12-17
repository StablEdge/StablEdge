/**
 * 主题的界面入口宿主（挂在主界面就绪分支）：
 * - 双击 `.sdt` / 启动参数带来的打开请求（`app_take_open_requests("theme")`）；
 * - 从资源管理器拖进窗口、没落在聊天输入卡片里的 `.sdt`；
 * - 导入审阅框（队首一个）与应用后的 15 秒试用条；
 * - 手动退回 / 恢复官方时的布局询问框。
 */
import { useCallback } from "react";
import { ThemeImportDialog } from "./import/ThemeImportDialog";
import { useThemeFileDrop } from "./import/useThemeFileDrop";
import { useThemeFileOpen } from "./import/useThemeFileOpen";
import { useThemeImportStore } from "./store/themeImportStore";
import { ThemeLayoutRevertDialog } from "./ui/ThemeLayoutRevertDialog";
import { ThemeTrialBar } from "./ui/ThemeTrialBar";

export function ThemeHost() {
  useThemeFileOpen();
  useThemeFileDrop();
  const current = useThemeImportStore((s) => s.queue[0] ?? null);
  const dequeue = useThemeImportStore((s) => s.dequeue);
  const finish = useCallback(() => dequeue(), [dequeue]);

  return (
    <>
      {current ? <ThemeImportDialog key={current} path={current} onDone={finish} /> : null}
      <ThemeTrialBar />
      <ThemeLayoutRevertDialog />
    </>
  );
}
