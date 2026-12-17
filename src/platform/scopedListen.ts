/**
 * 在 `useEffect` 里订阅事件的安全写法（前端空值审查 D2）。`listen*Event` 是异步的：
 * 组件在订阅完成前卸载时，`.then((fn) => { unlisten = fn; })` 的写法会在清理之后才拿到
 * 取消函数，监听从此挂着不放；订阅失败也没人接，成了未处理的 Promise 拒绝。
 *
 * 用法：`useEffect(() => scopedListen(() => listenUiEvent(NAME, handler), "label"), deps)`。
 * 返回同步清理函数：已订阅的立即取消；还没订阅完的，等订阅完成后马上取消。
 */
import { logger } from "./log";

type Unlisten = () => void;

export function scopedListen(subscribe: () => Promise<Unlisten>, label: string): Unlisten {
  let disposed = false;
  let unlisten: Unlisten | null = null;
  subscribe()
    .then((off) => {
      if (disposed) off();
      else unlisten = off;
    })
    .catch((error: unknown) => {
      logger.warn(`[listen] ${label} subscribe failed: ${String(error)}`);
    });
  return () => {
    disposed = true;
    unlisten?.();
    unlisten = null;
  };
}
