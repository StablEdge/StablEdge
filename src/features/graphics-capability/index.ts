/**
 * Linux 图形性能锁定：启动时向宿主要一次图形性能结论，判为低性能就把低图形模式锁定为开启。
 *
 * - 只在 Linux 上调用；Windows / macOS 不发 IPC，锁定状态始终是 `none`，行为与以前一致。
 * - 结论回来前先置 `pending`：按低图形渲染，免得弱机先跑一轮模糊与动画，但设置页不显示锁定。
 * - 锁定状态只在内存里，不改写、不持久化用户自己的低图形开关。
 * - IPC 失败按「不锁定」处理并记 warn，不让一次失败把用户困在低图形模式里。
 */
import { probeGraphicsCapability } from "../../platform/graphicsCapability";
import { isLinuxHost } from "../../platform/hostPlatform";
import { logger } from "../../platform/log";
import { LOW_GRAPHICS_LOCK, type LowGraphicsLock } from "../../shared/theme/constants";
import { useThemeStore } from "../../stores/themeStore";

const LOG_TAG = "[graphics-capability]";

function setLock(lock: LowGraphicsLock): void {
  useThemeStore.getState()._setLowGraphicsLock(lock);
}

/** 整个页面生命周期调用一次（`main.tsx`）；返回的 Promise 只供测试等待结论落地。 */
export async function installGraphicsCapability(): Promise<void> {
  if (!isLinuxHost()) return;
  setLock(LOW_GRAPHICS_LOCK.PENDING);
  try {
    const capability = await probeGraphicsCapability();
    setLock(capability.lowPerformance ? LOW_GRAPHICS_LOCK.LOCKED : LOW_GRAPHICS_LOCK.NONE);
  } catch (error: unknown) {
    logger.warn(`${LOG_TAG} probe failed, low graphics mode is not locked`, error);
    setLock(LOW_GRAPHICS_LOCK.NONE);
  }
}
