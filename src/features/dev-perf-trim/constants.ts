/** 开发期清理浏览器 user timing 缓冲（performance measures）的间隔。 */
export const DEV_PERF_TRIM_INTERVAL_MS = 60_000;

/** 该环境变量等于 VITE_ENV_FLAG_ON 时，开发期不关 React Performance Tracks（录性能时手动打开）。 */
export const VITE_ENV_REACT_PERF_TRACKS = "VITE_REACT_PERF_TRACKS";
export const VITE_ENV_FLAG_ON = "1";

/** react-dom 开发版在模块求值时检查 console 上这个方法是否为函数，决定是否打性能轨道。 */
export const REACT_PERF_TRACKS_PROBE_METHOD = "timeStamp";
