/**
 * 插件窗口（`plugin-window-*`）订阅宿主事件的通道（Q140）。
 *
 * 插件窗口的 capability 不含 `core:event:allow-listen`（Tauri event 插件没有按事件名的
 * scope，给了就能收全部宿主事件）。`listen.ts` / `windowFocus.ts` 在插件窗口里改走宿主命令
 * `plugin_window_listen`：宿主按白名单代为订阅本窗口事件，payload 经 `Channel` 推回。
 * 白名单外的事件宿主返回 `PLUGIN_WINDOW_COMMAND_DENIED`，这里原样 reject，调用方已有 `.catch`。
 *
 * `listen.ts` 运行期依赖本文件，所以这里不 import `listen.ts`（连类型也不取，避免模块循环）：
 * 事件与退订的形状在下面就地声明，与 Tauri `Event<T>` / `UnlistenFn` 结构一致，可直接互相赋值。
 */
import { WINDOW_LABEL } from "../generated/ipc_constants";
import { CMD } from "./commands";
import { Channel, invokeCmd } from "./invoke";
import { logger } from "./log";
import { currentWindowLabel } from "./windowIdentity";

/** Tauri 发给窗口自身的焦点事件；宿主 `listen_bridge` 白名单同名常量。 */
export const PLUGIN_WINDOW_FOCUS_EVENT = "tauri://focus";
export const PLUGIN_WINDOW_BLUR_EVENT = "tauri://blur";

/** 与 Tauri `Event<T>` 同形：事件名、订阅号、payload。 */
export interface PluginWindowEvent<T> {
  event: string;
  id: number;
  payload: T;
}

/** 与 Tauri `UnlistenFn` 同形。 */
export type PluginWindowUnlisten = () => void;

const NOOP = () => {};

/**
 * 当前前端是否跑在插件窗口壳页里。取不到窗口元数据（单测 mock 不带 label、纯浏览器预览）时
 * 按非插件窗口处理，保持原生 `listen` 路径。
 */
export function inPluginWindow(): boolean {
  try {
    const label: unknown = currentWindowLabel();
    return typeof label === "string" && label.startsWith(WINDOW_LABEL.PLUGIN_WINDOW_PREFIX);
  } catch {
    return false;
  }
}

/**
 * 经宿主白名单订阅一个事件，返回与 Tauri `listen` 同形态的 `Promise<UnlistenFn>`。
 * 退订可重复调用，只发一次 `plugin_window_unlisten`。
 */
export async function listenViaPluginWindow<T>(
  name: string,
  handler: (event: PluginWindowEvent<T>) => void,
): Promise<PluginWindowUnlisten> {
  let subscription = -1;
  const channel = new Channel<T>((payload) => {
    const event: PluginWindowEvent<T> = { event: name, id: subscription, payload };
    handler(event);
  });
  subscription = await invokeCmd(CMD.PLUGIN_WINDOW_LISTEN, {
    event: name,
    channel: channel.toJSON(),
  });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    channel.onmessage = NOOP;
    invokeCmd(CMD.PLUGIN_WINDOW_UNLISTEN, { id: subscription }).catch((error: unknown) => {
      logger.warn(`取消插件窗口事件订阅失败: ${String(error)}`);
    });
  };
}

/**
 * 插件窗口的焦点订阅：变化来自宿主转发的 `tauri://focus` / `tauri://blur`（只来自本窗口）。
 * 订阅时的现状取 `document.hasFocus()`：插件窗口不授予 `core:window:allow-is-focused`，
 * 而现有消费方（输入法锚点）会忽略初值，按焦点暂停的轮询不在插件窗口里挂载。
 */
export async function subscribePluginWindowFocus(
  listener: (focused: boolean) => void,
): Promise<{ unlisten: PluginWindowUnlisten; initial: boolean }> {
  const offFocus = await listenViaPluginWindow<null>(PLUGIN_WINDOW_FOCUS_EVENT, () =>
    listener(true),
  );
  let offBlur: PluginWindowUnlisten;
  try {
    offBlur = await listenViaPluginWindow<null>(PLUGIN_WINDOW_BLUR_EVENT, () => listener(false));
  } catch (error) {
    offFocus();
    throw error;
  }
  return {
    unlisten: () => {
      offFocus();
      offBlur();
    },
    initial: typeof document !== "undefined" && document.hasFocus(),
  };
}
