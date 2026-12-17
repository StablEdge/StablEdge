/**
 * P10-2：组件测试用的 zustand store mock 工厂。
 *
 * 业务层调用形态有两种：
 *   1. `useStore()` —— 返回完整 state；
 *   2. `useStore((s) => s.someField)` —— 通过 selector 取片段。
 *
 * 单纯把 store hook mock 成“返回固定对象”会让第二种用法塌成
 * `(state)(s => s.x)`，调用 selector 时 `state` 不是函数会抛错。
 * 这里复刻 zustand 的 hook 行为：未传 selector 直接返回 state，
 * 传 selector 时把 state 喂进去。
 *
 * `setState` 与 `getState` 暴露给测试体内部，便于在 act() 里改写
 * store 状态后断言组件重渲染。本 mock 不实现订阅/通知，因此
 * `setState` 只更新引用，组件不会自动重新渲染——需要重渲染时
 * 测试自己 rerender，或换成真实 store。
 */
type Listener = () => void;

export interface MockStoreApi<T extends object> {
  getState: () => T;
  setState: (partial: Partial<T> | ((state: T) => Partial<T>)) => void;
}

export type MockStoreHook<T extends object> = (<R>(selector?: (state: T) => R) => R | T) &
  MockStoreApi<T>;

export function createMockStore<T extends object>(initial: T): MockStoreHook<T> {
  let state: T = { ...initial };
  const listeners = new Set<Listener>();

  const hook = (<R>(selector?: (state: T) => R) =>
    selector ? selector(state) : state) as MockStoreHook<T>;

  hook.getState = () => state;
  hook.setState = (partial) => {
    const patch = typeof partial === "function" ? partial(state) : partial;
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };

  return hook;
}
