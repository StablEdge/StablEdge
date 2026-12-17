/**
 * 只有副作用的入口：开发期在 react / react-dom 求值之前关掉 React Performance Tracks。
 *
 * 必须是 main.tsx 的第一条 import，且本文件不能（直接或间接）引入 react / react-dom：
 * ESM 按 import 顺序深度优先求值，Vite 预构建的 react-dom chunk 在自身模块求值时才执行
 * react-dom 开发版代码、判断一次是否打性能轨道，排在后面就来不及了。
 * 生产构建里 `import.meta.env.DEV` 恒为 false，整段连同依赖被摇掉。
 * 需要录 React 性能轨道时，启动 dev 前设 VITE_REACT_PERF_TRACKS=1。
 */
import { disableReactPerfTracks } from "./disableReactPerfTracks";

if (import.meta.env.DEV) disableReactPerfTracks({ isDev: true, env: import.meta.env });
