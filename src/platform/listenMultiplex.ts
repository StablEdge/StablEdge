/**
 * 高频、多订阅者的宿主事件共用一个原生监听（0.4.7 日志 B1）。
 *
 * Tauri 2 的 `unlisten` 先在前端删掉回调，再异步 `invoke('plugin:event|unlisten')` 通知 Rust；
 * 这段往返里 Rust 照常把事件投给这个监听，前端就刷 `[TAURI] Couldn't find callback id`。
 * 对话流每条流各挂一个 `agent_stream` 监听、收到终止帧就注销，并发的其他流还在出帧，
 * 于是几乎每轮结束都刷一串。
 *
 * 这里每个事件名只挂一个原生监听，订阅者只进出本地集合：退订是同步删集合项，不再有
 * 「前端已删、Rust 未删」的空窗。原生监听在窗口存活期间保留，不随订阅者清零而注销。
 * 某个订阅者抛错只记日志，不影响同一帧分发给其他订阅者（原来各自是独立监听）。
 */
import { logger } from "./log";

// 只写宿主事件的最小形状，不引 listen.ts：listen.ts 在运行期引本文件，反向引用会成环。
interface HostEvent<T> {
  event: string;
  id: number;
  payload: T;
}
type UnlistenFn = () => void;
type EventCallback<T> = (event: HostEvent<T>) => void;
type NativeListen = (name: string, handler: EventCallback<unknown>) => Promise<UnlistenFn>;

interface Hub {
  subscribers: Set<EventCallback<unknown>>;
  native: Promise<UnlistenFn> | null;
}

export function createListenMultiplexer(nativeListen: NativeListen) {
  const hubs = new Map<string, Hub>();

  const dispatch = (name: string, hub: Hub) => (event: HostEvent<unknown>) => {
    for (const subscriber of [...hub.subscribers]) {
      try {
        subscriber(event);
      } catch (error) {
        logger.error(`[listen] ${name} 订阅者处理失败: ${String(error)}`);
      }
    }
  };

  return function multiplexedListen<T>(
    name: string,
    handler: EventCallback<T>,
  ): Promise<UnlistenFn> {
    let hub = hubs.get(name);
    if (!hub) {
      hub = { subscribers: new Set(), native: null };
      hubs.set(name, hub);
    }
    const current = hub;
    // 每次订阅包一层，同一个 handler 订阅两次也各自独立退订。
    const subscriber: EventCallback<unknown> = (event) => handler(event as HostEvent<T>);
    current.subscribers.add(subscriber);
    if (!current.native) current.native = nativeListen(name, dispatch(name, current));
    const native = current.native;
    return native.then(
      () => () => {
        current.subscribers.delete(subscriber);
      },
      (error: unknown) => {
        current.subscribers.delete(subscriber);
        if (current.native === native) current.native = null;
        throw error;
      },
    );
  };
}
