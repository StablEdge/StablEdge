/**
 * 「自动更新」开关（设置 → 关于）。
 *
 * 开（默认）：发现非强制的新版本后在后台下载，下好后只提示「重启生效」。
 * 关：回到手动模式，发现新版本弹更新窗口，由用户点「下载并安装」。
 * 强制更新不看这个开关，始终弹窗。
 *
 * 存在 localStorage 而不是按账号的 UI 偏好里：更新检查在登录前就会跑，
 * 而且这是「这台电脑要不要自己下载更新」，不该随账号切换而变。
 */
import { STORAGE_KEY } from "../../platform/storage";

const AUTO_UPDATE_ON = "1";
const AUTO_UPDATE_OFF = "0";

const listeners = new Set<() => void>();

/** 没写过按开；存储读不到时无法确认用户的选择，按关处理（不擅自下载）。 */
export function isAutoUpdateEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY.SE_AUTO_UPDATE_V1) !== AUTO_UPDATE_OFF;
  } catch {
    return false;
  }
}

/** 返回是否写入成功；失败时调用方应把开关拨回原位，不能让界面显示一个没存下的状态。 */
export function setAutoUpdateEnabled(enabled: boolean): boolean {
  try {
    localStorage.setItem(STORAGE_KEY.SE_AUTO_UPDATE_V1, enabled ? AUTO_UPDATE_ON : AUTO_UPDATE_OFF);
  } catch {
    return false;
  }
  listeners.forEach((listener) => listener());
  return true;
}

/**
 * 开关一变就通知，返回取消订阅的函数。本窗口里改的由 `setAutoUpdateEnabled` 直接通知；
 * 别的窗口改的不会经过这里，要靠浏览器的 `storage` 事件传过来。
 * 收到通知后用 `isAutoUpdateEnabled()` 读新值。
 */
export function subscribeAutoUpdatePreference(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    // key 为 null 表示整个存储被清空，开关也跟着回到了默认值。
    if (event.key === null || event.key === STORAGE_KEY.SE_AUTO_UPDATE_V1) listener();
  };
  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}
