/**
 * 主窗口尺寸约束的 Tauri 收敛点。
 *
 * 对应 `docs/工程化落地标准.md` §7.4：业务/布局模块**禁止**直接
 * `import ... from "@tauri-apps/api/window"` / `"@tauri-apps/api/dpi"`，窗口尺寸
 * 这类原生能力一律经 `src/platform/*` 收敛。布局层只算出"需要多宽"，由本模块
 * 负责把它落到系统窗口上。
 */
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { logger } from "./log";
import { APP_BASE_MIN_HEIGHT, APP_BASE_MIN_WIDTH } from "./windowMinSize";

let mainWindowSizingSuspended = false;
let mainWindowSizingGeneration = 0;

/**
 * 登录态边界暂停主界面的异步尺寸调整，并使已经在途的旧任务失效。
 *
 * 登出清空布局 Store 会触发多次 `ensureMainWindowMinSize`。如果这些任务在登录页锁定
 * 960×720 后才继续执行，就会重新写入工作区最小尺寸，把登录窗口撑大。
 */
export function setMainWindowSizingSuspended(suspended: boolean): void {
  if (mainWindowSizingSuspended === suspended) return;
  mainWindowSizingSuspended = suspended;
  mainWindowSizingGeneration += 1;
}

/**
 * 确保主窗口的最小宽高不小于给定值，必要时同步放大当前窗口。
 *
 * 三栏支持上下排布后，高度也会被布局撑起来（三栏竖着叠时需要的高度远大于横排），
 * 所以两个维度都由布局层算出后传进来。两个方向都在这里与应用基础下限取大：调用方
 * 只需回答「这套布局需要多大」，不必各自记得再兜一次底。
 *
 * 最大化 / 全屏时**完全不碰**窗口尺寸约束：多屏环境下若窗口在较窄的副屏上
 * 全屏，所需尺寸可能超过该屏，`setMinSize` / `setSize` 都会强制窗口变大，从而把
 * 系统级窗口踢出最大化/全屏态（用户实测的"收起/关闭/切换一级页面自动退出全屏"）。
 * 窗口化后下一次布局重算会重新应用，无需在此处理。
 */
export async function ensureMainWindowMinSize(
  requiredWidth: number = APP_BASE_MIN_WIDTH,
  requiredHeight: number = APP_BASE_MIN_HEIGHT,
): Promise<void> {
  const generation = mainWindowSizingGeneration;
  const isCurrent = () => !mainWindowSizingSuspended && generation === mainWindowSizingGeneration;
  if (!isCurrent()) return;

  const minWidth = Math.max(APP_BASE_MIN_WIDTH, requiredWidth);
  const minHeight = Math.max(APP_BASE_MIN_HEIGHT, requiredHeight);
  try {
    const appWindow = getCurrentWindow();
    const isExpanded = async () => {
      const maximized = await appWindow.isMaximized();
      // 两次宿主查询之间也保留 generation 闸门，避免暂停后继续发多余 IPC。
      if (!isCurrent() || maximized) return true;
      return appWindow.isFullscreen();
    };
    if (!isCurrent() || (await isExpanded())) return;

    const scaleFactor = await appWindow.scaleFactor();
    // 多屏最大化与本任务并发时，初次检查可能仍是 windowed。每个尺寸写入点前都要
    // 重新检查，避免旧屏上的异步任务把已最大化窗口覆盖回旧物理尺寸。
    if (!isCurrent() || (await isExpanded())) return;
    await appWindow.setMinSize(new LogicalSize(minWidth, minHeight));
    if (!isCurrent() || (await isExpanded())) return;

    const size = await appWindow.innerSize();
    if (!isCurrent()) return;
    const currentWidth = size.width / scaleFactor;
    const currentHeight = size.height / scaleFactor;
    if (currentWidth >= minWidth && currentHeight >= minHeight) return;

    if (!isCurrent() || (await isExpanded())) return;
    await appWindow.setSize(
      new LogicalSize(Math.max(currentWidth, minWidth), Math.max(currentHeight, minHeight)),
    );
  } catch (e) {
    logger.warn(`调整主窗口最小尺寸失败: ${String(e)}`);
  }
}
