/**
 * 主窗口最小尺寸的单点真源（无依赖，可被纯逻辑模块直接引用）。
 *
 * 这两个值必须与 `src-tauri/tauri.conf.json` 的 `app.windows[main].minWidth /
 * minHeight` 保持一致：配置里的那份在 JS 加载前就约束了冷启动窗口，这里的这份用于
 * 运行期按布局重新下发约束。两边漂移会让窗口在启动后突然被拉大或可以被拖得比出厂
 * 下限更小，因此由 `windowMinSize.test.ts` 锁死一致性。
 */
export const APP_BASE_MIN_WIDTH = 1100;
export const APP_BASE_MIN_HEIGHT = 600;
