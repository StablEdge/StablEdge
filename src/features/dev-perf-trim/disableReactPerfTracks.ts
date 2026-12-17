import {
  REACT_PERF_TRACKS_PROBE_METHOD,
  VITE_ENV_FLAG_ON,
  VITE_ENV_REACT_PERF_TRACKS,
} from "./constants";

export type DisableReactPerfTracksOptions = {
  isDev: boolean;
  env: Readonly<Record<string, unknown>>;
  /** 被遮挡的 console；默认全局 console，测试传替身。 */
  target?: object;
};

/**
 * 开发期关掉 React 19.2 开发版的 Performance Tracks。
 *
 * 为什么：性能轨道开着时，react-dom 开发版每次提交都会对每个组件的新旧 props 做深比较
 * （一路走进对话段数组和正文），再带着差异 `performance.measure`。长对话流式输出时，
 * 这一步在主线程上形成 1.7～3.3 秒的长任务，界面只剩每秒几帧。
 *
 * 做法：react-dom 只在自身模块求值时判断一次 `typeof console.timeStamp === "function"`，
 * 结果为假就整套跳过（含 props 深比较）。所以要在 react-dom 求值前把 `console.timeStamp` 遮成
 * 非函数——调用方必须在 react / react-dom 之前执行（见 disableReactPerfTracksEarly.ts）。
 * react-dom 里每处 `console.timeStamp` 调用都先判断这个开关，遮掉不会报错；项目代码不用它。
 *
 * 返回恢复函数；不动 console 时返回 null（非开发期、开关打开、属性不可改）。
 */
export function disableReactPerfTracks({
  isDev,
  env,
  target = console,
}: DisableReactPerfTracksOptions): (() => void) | null {
  if (!isDev || env[VITE_ENV_REACT_PERF_TRACKS] === VITE_ENV_FLAG_ON) return null;
  const original = Object.getOwnPropertyDescriptor(target, REACT_PERF_TRACKS_PROBE_METHOD);
  if (original?.configurable === false) return null;
  Object.defineProperty(target, REACT_PERF_TRACKS_PROBE_METHOD, {
    value: undefined,
    configurable: true,
    writable: true,
    enumerable: original?.enumerable ?? true,
  });
  return () => {
    if (original) Object.defineProperty(target, REACT_PERF_TRACKS_PROBE_METHOD, original);
    else Reflect.deleteProperty(target, REACT_PERF_TRACKS_PROBE_METHOD);
  };
}
