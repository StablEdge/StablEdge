/**
 * 登录页窗口尺寸（960×720 起步并作下限，可缩放 / 最大化，0007）的唯一收敛点。
 * 解锁时宿主还原退出登录前的全屏 / 最大化（0029）。
 *
 * 调用方只声明「现在要不要锁」，本模块按**最新期望**串行落到宿主：在途指令完成后
 * 若期望已变，再补发一次反向指令；期望来回翻转但最终未变时不再多发 IPC。
 *
 * 不能靠「挂载计数 + 指令队列」配对：开发态 StrictMode 双挂载、Fast Refresh 换出新的
 * 组件实例时，新旧实例各持一份计数，最后一次解锁可能被吞掉，主界面就停在
 * resizable=false，边框拖不动。期望状态只有一份，与谁先卸载、谁后挂载无关。
 */
import { CMD } from "./commands";
import { invokeCommand } from "./invoke";
import { logger } from "./log";
import { APP_BASE_MIN_HEIGHT, APP_BASE_MIN_WIDTH } from "./windowMinSize";
import { setMainWindowSizingSuspended } from "./windowSize";

// 改登录尺寸时同步改 src-tauri/src/app_lifecycle/linux_first_map.rs（Linux 首次启动按它露面）。
const LOGIN_WINDOW_WIDTH = 960;
const LOGIN_WINDOW_HEIGHT = 720;

let desiredLocked = false;
/** 宿主当前已落地的状态；进程启动时窗口按配置是可缩放的。 */
let appliedLocked = false;
let draining: Promise<void> | null = null;

async function applyLock(locked: boolean): Promise<void> {
  try {
    if (locked) {
      await invokeCommand<void>(CMD.WINDOW_LOCK_SIZE, {
        width: LOGIN_WINDOW_WIDTH,
        height: LOGIN_WINDOW_HEIGHT,
      });
    } else {
      await invokeCommand<void>(CMD.WINDOW_UNLOCK_SIZE, {
        width: 1280,
        height: 800,
        minW: APP_BASE_MIN_WIDTH,
        minH: APP_BASE_MIN_HEIGHT,
      });
    }
  } catch (e) {
    logger.error(locked ? "Failed to lock window:" : "Failed to unlock window:", e);
  }
  // 失败也记为已落地：避免对同一个失败指令死循环重试，下次期望变化时会再发。
  appliedLocked = locked;
}

async function drain(): Promise<void> {
  try {
    while (appliedLocked !== desiredLocked) {
      await applyLock(desiredLocked);
    }
  } finally {
    // 与循环判定处于同一微任务：期望不会在「判定已收敛」与「清空句柄」之间漏掉。
    draining = null;
  }
}

/** 声明登录页窗口锁的期望状态；返回本轮收敛完成的 Promise（测试用）。 */
export function setLoginWindowLocked(locked: boolean): Promise<void> {
  desiredLocked = locked;
  // 暂停闸门同步切换：登录页期间主界面遗留的尺寸任务不能把锁定窗口撑大。
  setMainWindowSizingSuspended(locked);
  if (draining) return draining;
  if (appliedLocked === desiredLocked) return Promise.resolve();
  draining = drain();
  return draining;
}

/** 仅测试使用：重置模块状态。 */
export function resetLoginWindowLockForTest(): void {
  desiredLocked = false;
  appliedLocked = false;
  draining = null;
  setMainWindowSizingSuspended(false);
}
