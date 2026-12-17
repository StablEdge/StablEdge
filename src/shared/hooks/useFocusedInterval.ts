import { useEffect, useRef } from "react";
import { subscribeWindowFocus } from "../../platform/windowFocus";

/**
 * 只在本窗口获得焦点时按 `intervalMs` 调用 `callback`；重新获得焦点时立即补一次。
 *
 * 焦点以原生窗口事件为准（见 `subscribeWindowFocus`）；订阅失败时按"始终聚焦"处理，
 * 退化为普通 `setInterval`。首次调用由调用方自行决定，这里不在挂载时触发。
 */
export function useFocusedInterval(callback: () => void, intervalMs: number): void {
  const callbackRef = useRef(callback);
  useEffect(() => {
    callbackRef.current = callback;
  }, [callback]);

  useEffect(() => {
    let disposed = false;
    let focused = true;
    let timer: number | undefined;
    let unsubscribe: (() => void) | undefined;

    const start = () => {
      if (timer === undefined) {
        timer = window.setInterval(() => callbackRef.current(), intervalMs);
      }
    };
    const stop = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };

    start();
    void subscribeWindowFocus((next) => {
      if (disposed || next === focused) return;
      focused = next;
      if (next) {
        callbackRef.current();
        start();
      } else {
        stop();
      }
    }).then((dispose) => {
      if (disposed) dispose();
      else unsubscribe = dispose;
    });

    return () => {
      disposed = true;
      stop();
      unsubscribe?.();
    };
  }, [intervalMs]);
}
