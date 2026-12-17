/**
 * 对话 store 的「暂缓通知」（Q-286 1c）。
 *
 * 多路流同时在跑时，主线程的大头不是渲染，而是每次 `set` 都要跑一遍全部订阅者：组件选择器、
 * 标签栏的逐标签扫描、几十处非 React 订阅。看不见的对话也按帧写 store，订阅者就被看不见的
 * 更新占满。这里让「看不见的对话的流帧」写 store 时：
 * - **状态立刻改**：handler 写完马上 `get()` 读到的就是新值，写后即读的逻辑不用动；
 * - **不立刻通知**：记下暂缓开始时的旧状态，之后统一通知一次，订阅者拿到
 *   `(最新状态, 暂缓开始时的旧状态)`，按前后差异判断的订阅者能看到这段时间的全部变化。
 *
 * 积压的通知在下面任一情况立刻发出：
 * - 到点（`STREAM_BACKGROUND_NOTIFY_MS`）；
 * - 任何一次普通的 `set`（它本来就要通知，顺带把积压的一起发）；
 * - 显式 `flushChatNotify()`：紧急帧（审批、提问、终止…）、窗口变可见、账号冻结、页面卸载等。
 *
 * 只认最外层：嵌套的 `holdChatNotify` 不另起暂缓；handler 抛错时也一定退出暂缓（try/finally）。
 * 默认关闭（单测保持原有的同步通知时序），由应用启动时 `setChatNotifyHoldEnabled(true)` 打开。
 */
import type { StateCreator, StoreApi } from "zustand";

/** 看不见的对话积压的通知最多等这么久就发出（ms）。 */
export const STREAM_BACKGROUND_NOTIFY_MS = 1000;

type Listener<T> = (state: T, previous: T) => void;

let enabled = false;
let holdDepth = 0;
const flushers = new Set<() => void>();

/** 打开 / 关闭暂缓；关闭时先把积压的通知发出去。 */
export function setChatNotifyHoldEnabled(on: boolean): void {
  if (!on) flushChatNotify();
  enabled = on;
}

export function isChatNotifyHoldEnabled(): boolean {
  return enabled;
}

/** 在暂缓区间里跑 `run`：其间的 `set` 立刻改状态、不立刻通知。未打开时直接跑。 */
export function holdChatNotify(run: () => void): void {
  if (!enabled) {
    run();
    return;
  }
  holdDepth += 1;
  try {
    run();
  } finally {
    holdDepth -= 1;
  }
}

/** 立刻发出所有积压的通知（没有积压时什么也不做）。 */
export function flushChatNotify(): void {
  for (const flush of [...flushers]) flush();
}

/**
 * zustand 中间件：接管 `api.subscribe`，按上面的规则决定通知时机。做法与
 * `subscribeWithSelector` 相同（替换 `api.subscribe`），不改 state 的结构。
 */
export function withNotifyHold<T>(initializer: StateCreator<T, [], []>): StateCreator<T, [], []> {
  return (set, get, api: StoreApi<T>) => {
    const listeners = new Set<Listener<T>>();
    let held = false;
    let heldPrevious: T | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const deliver = (state: T, previous: T) => {
      for (const listener of [...listeners]) listener(state, previous);
    };
    const takeHeldPrevious = (): T | null => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (!held) return null;
      const previous = heldPrevious;
      held = false;
      heldPrevious = null;
      return previous;
    };
    const flush = () => {
      const previous = takeHeldPrevious();
      if (previous !== null) deliver(api.getState(), previous);
    };

    api.subscribe((state, previous) => {
      if (enabled && holdDepth > 0) {
        if (!held) {
          held = true;
          heldPrevious = previous;
        }
        if (timer === null) timer = setTimeout(flush, STREAM_BACKGROUND_NOTIFY_MS);
        return;
      }
      deliver(state, takeHeldPrevious() ?? previous);
    });
    api.subscribe = (listener: Listener<T>) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    };
    flushers.add(flush);
    return initializer(set, get, api);
  };
}
