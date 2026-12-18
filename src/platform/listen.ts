/**
 * 统一的 Tauri `listen` 封装。
 *
 * 对应 `docs/工程化落地标准.md`：
 * - §2.3：所有跨进程 / 跨窗口事件必须登记名称与 payload 结构；`listen` 首参
 *   一律来自 `src/platform/events.ts` 的 `EVENT.*` 常量（§2.5）。
 * - §7.4：**禁止前端组件内直接 `import { listen } from '@tauri-apps/api/event'`**，
 *   一律经 `src/platform/*` 收敛。本文件是目标收敛点，与 `invoke.ts` 同位。
 *
 * 相较于直接 `listen<PayloadType>(EVENT.HOST.XXX, handler)`：
 * - handler 的 `event.payload` 类型由 `EVENT.*` / `TAURI_EVENT.*` 的字面量常量
 *   决定（走 `events.ts` 里的 `HostEventPayloadMap` / `UiEventPayloadMap` /
 *   `TauriEventPayloadMap`），调用方**写错事件名或忘记登记 payload 类型**都会
 *   在编译期报错。
 * - 和 `invoke.ts` 的 `invokeCmd` 同源思路——运行期与 Tauri 原生 `listen` 行为
 *   一致，只是多了一层编译期契约门禁。
 *
 * **事件分三类入口**：`listenHostEvent` 收业务 HOST 事件、`listenUiEvent` 收前端
 * 内部 UI 事件、`listenTauriEvent` 收 `tauri://*` 原生 webview 事件。三条入口各
 * 自对应一张 payload map，互不越界。P1-1b 收尾 PR（2026-04-22）新增第三条入
 * 口后，业务文件一律经 platform 层订阅，`rg -l 'from "@tauri-apps/api/event"'
 * src/` 在业务代码目录下应当 0 命中。
 *
 * **为什么与 `events.ts` 分文件**：`events.ts` 只含类型 + 常量，无运行期 import；
 * 本文件需要真正 import `@tauri-apps/api/event`，按"业务文件不直引 Tauri API"
 * 的口径集中到这里一处。
 */
import { listen, type Event, type EventCallback, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { HOST_EVENT } from "../generated/ipc_constants";
import { PLUGIN_EVENT } from "../generated/pluginProtocol";
import { CONTENT_AUDIT_HOST_EVENT } from "./contentAuditEvents";
import { FOLDERS_HOST_EVENT, type FoldersChangedPayload } from "./foldersEvents";
import { logger } from "./log";
import { createListenMultiplexer } from "./listenMultiplex";
import { inPluginWindow, listenViaPluginWindow } from "./pluginWindowListen";
import type {
  HostEventName,
  HostEventPayloadMap,
  TauriEventName,
  TauriEventPayloadMap,
  UiEventName,
  UiEventPayloadMap,
} from "./events";

/**
 * Tauri 原生 `UnlistenFn` 类型的**前端唯一对外入口**。
 *
 * 业务文件需要在模块顶层持有 `listenHostEvent` / `listenUiEvent` 的取消
 * 句柄（如 `chatStore.ts` 的 `_streamUnlisten`）时，从本文件 import 这个
 * 类型而非 `@tauri-apps/api/event`——以满足 §7.4 "业务文件不直引
 * `@tauri-apps/api/event`" 的硬约束。仅类型 re-export，零运行期成本。
 */
export type { UnlistenFn };

/**
 * Tauri 原生 `Event<T>` 类型的**前端唯一对外入口**。
 *
 * 业务文件 / 单测在 mock listen handler 时需要构造 `Event<Payload>` 形参
 * （见 `useAgentStreamE2eObserver.test.tsx`）；从本文件 re-export 让单测
 * 不必直引 `@tauri-apps/api/event`，与 `UnlistenFn` 同口径。仅类型，零
 * 运行期成本。
 */
export type { Event };

const UNLISTEN_RETRY_DELAY_MS = 16;
const UNLISTEN_RETRY_LIMIT = 60;

/**
 * 让 Tauri 原生 `UnlistenFn` 可以在 `listen` resolve 后立即、重复调用。
 *
 * Tauri 2 的前端监听表由 Rust 在 `plugin:event|listen` 返回后经 `webview.eval`
 * 异步写入；此前调用 unlisten 会在 `unregisterListener` 读 `handlerId` 时抛
 * `TypeError`，且抛在 `plugin:event|unlisten` 之前——后端监听不会被注销，回调
 * 随后照常触发（StrictMode 双挂载必现）。遇到 `TypeError` 时延后重试直到登记落地；
 * 重复调用只生效一次。
 */
export function hardenUnlisten(raw: UnlistenFn): UnlistenFn {
  let called = false;
  return () => {
    if (called) return;
    called = true;
    const attempt = (retriesLeft: number) => {
      const onError = (error: unknown) => {
        if (error instanceof TypeError && retriesLeft > 0) {
          setTimeout(() => attempt(retriesLeft - 1), UNLISTEN_RETRY_DELAY_MS);
          return;
        }
        logger.warn(`取消事件监听失败: ${String(error)}`);
      };
      let result: unknown;
      try {
        result = raw();
      } catch (error) {
        onError(error);
        return;
      }
      if (result instanceof Promise) result.catch(onError);
    };
    attempt(UNLISTEN_RETRY_LIMIT);
  };
}

/**
 * 插件窗口（`plugin-window-*`）没有 `core:event:allow-listen`，所有入口一律改走宿主白名单
 * 命令（`pluginWindowListen.ts`）：宿主只按本窗口订阅，白名单外的事件直接 reject。
 */
function routedListen<T>(
  name: string,
  handler: EventCallback<T>,
  native: () => Promise<UnlistenFn>,
): Promise<UnlistenFn> {
  if (inPluginWindow()) return listenViaPluginWindow<T>(name, handler);
  return native().then(hardenUnlisten);
}

function hardenedListen<T>(name: string, handler: EventCallback<T>): Promise<UnlistenFn> {
  return routedListen(name, handler, () => listen<T>(name, handler));
}

/** 每条对话流各订一次、终止帧即退订的事件：共用一个原生监听（见 `listenMultiplex.ts`）。 */
const MULTIPLEXED_HOST_EVENTS: ReadonlySet<string> = new Set([HOST_EVENT.AGENT_STREAM]);
const multiplexedListen = createListenMultiplexer(hardenedListen);

/**
 * 订阅宿主 → 前端事件（`EVENT.HOST.*`）。
 *
 * 返回 `Promise<UnlistenFn>`，与 Tauri 原生 `listen` 形态一致，便于在 React
 * `useEffect` 清理函数里 `unlisten.then((fn) => fn())`。
 *
 * @example
 * ```ts
 * useEffect(() => {
 *   const unlisten = listenHostEvent(EVENT.HOST.SIDECAR_READY, (e) => {
 *     setPort(e.payload.port);
 *   });
 *   return () => { unlisten.then((fn) => fn()); };
 * }, []);
 * ```
 */
export function listenHostEvent<N extends HostEventName>(
  name: N,
  handler: EventCallback<HostEventPayloadMap[N]>,
): Promise<UnlistenFn> {
  if (MULTIPLEXED_HOST_EVENTS.has(name)) {
    return multiplexedListen<HostEventPayloadMap[N]>(name, handler);
  }
  return hardenedListen<HostEventPayloadMap[N]>(name, handler);
}

/**
 * 只收发给**当前窗口**的宿主事件（宿主 `emit_to(webview_window(label))`），外加广播。
 *
 * `listenHostEvent` 注册的是 Any 目标，会收到发给任何窗口的事件；多窗口下
 * 窗口专属的事件（系统通知点击等）必须走这里，否则每个窗口都会响应。
 */
export function listenHostEventInWindow<N extends HostEventName>(
  name: N,
  handler: EventCallback<HostEventPayloadMap[N]>,
): Promise<UnlistenFn> {
  return routedListen(name, handler, () =>
    getCurrentWebviewWindow().listen<HostEventPayloadMap[N]>(name, handler),
  );
}

/** 侧栏分组变化（`folders_changed`，广播，docs/events.md §2.68）；事件名登记在 `foldersEvents.ts`。 */
export function listenFoldersChanged(
  handler: EventCallback<FoldersChangedPayload>,
): Promise<UnlistenFn> {
  return hardenedListen<FoldersChangedPayload>(FOLDERS_HOST_EVENT.FOLDERS_CHANGED, handler);
}

/** 员工告知变化（`content_audit_notice_changed`，广播，Q-314）；负载形状由调用方解析，见 `contentAuditEvents.ts`。 */
export function listenContentAuditNoticeChanged(
  handler: EventCallback<unknown>,
): Promise<UnlistenFn> {
  return hardenedListen<unknown>(CONTENT_AUDIT_HOST_EVENT.NOTICE_CHANGED, handler);
}

export interface PluginLifecycleEvent {
  plugin_id: string;
  status: string;
  code: string | null;
}

/** 插件注册表生命周期事件；安装、启停、升级和卸载后用于立即刷新宿主贡献槽。 */
export function listenPluginLifecycleEvent(
  handler: EventCallback<PluginLifecycleEvent>,
): Promise<UnlistenFn> {
  return hardenedListen<PluginLifecycleEvent>(PLUGIN_EVENT.PLUGIN_LIFECYCLE_CHANGED, handler);
}

/** 宿主 `plugin_worker_lifecycle_changed`：同一 Worker 500 ms 内已合并，`error_code` 只有错误码。 */
export interface PluginWorkerLifecycleEvent {
  plugin_id: string;
  plugin_version: string;
  worker_id: string;
  state: string;
  error_code: string | null;
}

/** Worker 运行状态变化（插件平台 #10b）；只发主窗口，由它转给同插件的界面实例。 */
export function listenPluginWorkerLifecycleEvent(
  handler: EventCallback<PluginWorkerLifecycleEvent>,
): Promise<UnlistenFn> {
  return hardenedListen<PluginWorkerLifecycleEvent>(
    PLUGIN_EVENT.PLUGIN_WORKER_LIFECYCLE_CHANGED,
    handler,
  );
}

/** 宿主 `plugin_worker_progress`：一次 Worker 调用的进度，载荷带唯一目标界面实例 id。 */
export interface PluginWorkerProgressEvent {
  /** broker 的 request_id，等于界面 `worker.invokeCancelable` 的 client_request_id。 */
  request_id: string;
  plugin_id: string;
  worker_id: string;
  instance_id: string;
  progress: number;
  message: string | null;
}

/** Worker 进度（0.4.5）；只发主窗口，由它按 instance_id 投给发起调用的那个界面实例。 */
export function listenPluginWorkerProgressEvent(
  handler: EventCallback<PluginWorkerProgressEvent>,
): Promise<UnlistenFn> {
  return hardenedListen<PluginWorkerProgressEvent>(PLUGIN_EVENT.PLUGIN_WORKER_PROGRESS, handler);
}

/** `app_open_requested` 的 payload（宿主 `commands::file_open::OpenRequest`）。 */
export interface AppOpenRequestPayload {
  /** `"plugin"`（`.seplugin`）或 `"theme"`（`.sdt`）。 */
  kind: string;
  path: string;
}

/**
 * 应用已在运行时又收到打开请求（双击 `.seplugin` / `.sdt`、Skill 请求预览主题）：宿主只通知
 * 最近聚焦的工作区窗口，每条请求一次；请求本身仍经 `app_take_open_requests({ kind })` 按类取走
 * （`docs/events.md` §2.20）。
 */
export function listenAppOpenRequestedInWindow(
  handler: (request: AppOpenRequestPayload) => void,
): Promise<UnlistenFn> {
  const name = HOST_EVENT.APP_OPEN_REQUESTED;
  return routedListen<AppOpenRequestPayload>(
    name,
    (event) => handler(event.payload),
    () =>
      getCurrentWebviewWindow().listen<AppOpenRequestPayload>(name, (event) =>
        handler(event.payload),
      ),
  );
}

/** 订阅前端内部事件（`EVENT.UI.*`）。语义 / 形态与 `listenHostEvent` 对偶。 */
export function listenUiEvent<N extends UiEventName>(
  name: N,
  handler: EventCallback<UiEventPayloadMap[N]>,
): Promise<UnlistenFn> {
  return hardenedListen<UiEventPayloadMap[N]>(name, handler);
}

/**
 * 订阅 Tauri 原生 webview 事件（`TAURI_EVENT.*`，即 `tauri://*`）。
 *
 * 与 `listenHostEvent` / `listenUiEvent` 的区分：
 * - 前两者覆盖 `docs/events.md` 登记的业务事件（契约由仓库控制）；
 * - 本函数覆盖 Tauri SDK 内建事件（契约由 Tauri 版本控制，如 drag-drop 家族）。
 *
 * 形态对偶：首参限定 `TauriEventName`，handler payload 类型由 `TauriEventPayloadMap`
 * 推导；新增 `tauri://*` 监听前必须在 `events.ts` 的 `TAURI_EVENT` 字典与
 * `TauriEventPayloadMap` 里同步登记，否则 TS 会在调用点直接报错。
 *
 * @example
 * ```ts
 * useEffect(() => {
 *   const un = listenTauriEvent(TAURI_EVENT.DRAG_DROP, (e) => {
 *     const paths = e.payload.paths ?? [];
 *     // ...
 *   });
 *   return () => { un.then((fn) => fn()); };
 * }, []);
 * ```
 */
export function listenTauriEvent<N extends TauriEventName>(
  name: N,
  handler: EventCallback<TauriEventPayloadMap[N]>,
): Promise<UnlistenFn> {
  // 只收本 webview 的拖拽（同官方 `onDragDropEvent`）。全局 `listen` 是 Any 目标，会收到
  // 别的窗口、内嵌浏览器子 webview 的拖拽，坐标却按本页 DOM 命中，落点会被判到文件区等处。
  return routedListen(name, handler, () =>
    getCurrentWebview().listen<TauriEventPayloadMap[N]>(name, handler),
  );
}
