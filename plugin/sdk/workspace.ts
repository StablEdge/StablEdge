import type {
  PluginWindowCapabilities,
  PluginWindowDisplay,
  PluginWindowEventMap,
  PluginWindowHandle,
  PluginWindowOpenResult,
  PluginWindowPosition,
  PluginWindowSize,
} from "./windowTypes";
import type {
  PluginAccountBalance,
  PluginAccountUsage,
  PluginAccountUsageByModel,
  PluginAgentLiteMessagePage,
  PluginAgentLiteMessagesOptions,
  PluginAgentLiteModel,
  PluginAgentLiteProject,
  PluginAgentLiteSendOptions,
  PluginAgentLiteSendResult,
  PluginAgentLiteThread,
} from "./agentLite";
import type { PluginStarterViewApplyResult, StarterViewContext } from "./starterViewTypes";

export type {
  PluginWindowCapabilities,
  PluginWindowChrome,
  PluginWindowClosedEvent,
  PluginWindowCloseReason,
  PluginWindowDisplay,
  PluginWindowEventMap,
  PluginWindowFocusEvent,
  PluginWindowHandle,
  PluginWindowOpenedEvent,
  PluginWindowOpenResult,
  PluginWindowPosition,
  PluginWindowSize,
} from "./windowTypes";
export type * from "./agentLite";
export type {
  PluginStarterViewApplyResult,
  StarterViewCardSource,
  StarterViewContext,
} from "./starterViewTypes";
export { STARTER_VIEW_CONTEXT_KEYS } from "./starterViewTypes";

export type PluginWorkspacePlacement = "replace_files" | "replace_editor" | "replace_both";

export interface PluginHostIdentity {
  user_id: string;
  tenant_id: string;
  device_id: string;
}

export interface PluginWorkspaceContext {
  plugin_id: string;
  workspace_id: string;
  instance_id: string;
  placement: PluginWorkspacePlacement;
  /** 当前实例由宿主实际授予的 Manifest capability。 */
  granted_permissions: string[];
  theme: "light" | "dark";
  /** 命中的插件语言条目；未声明 `i18n` 时为宿主语言。 */
  locale: string;
  /** 该语言 `ui_catalog` 的词条；无则空对象。绝不含宿主词条。 */
  messages: Record<string, string>;
  /** 当前宿主身份快照；旧版 Host 可能不返回。不得持久化为授权依据。 */
  user?: PluginHostIdentity;
}

export interface PluginI18nSnapshot {
  locale: string;
  messages: Record<string, string>;
}

export type PluginWorkspaceContextSnapshot = Record<string, unknown>;

export interface PluginWorkspaceBlobRef {
  blob_id: string;
  src: string;
  media_type: string;
  size_bytes: number;
  filename: string | null;
  created_at: number;
}

export interface PluginWorkspaceBlobPutOptions {
  media_type?: string;
  filename?: string;
}

export interface PluginWorkspaceStorageUsage {
  kv_used_bytes: number;
  kv_total_limit_bytes: number;
  kv_item_limit_bytes: number;
  blob_used_bytes: number;
  blob_total_limit_bytes: number;
  blob_item_limit_bytes: number;
}

export interface PluginWorkspaceQuotaErrorDetails {
  key?: string;
  actualBytes?: number;
  limitBytes?: number;
  usedBytes?: number;
  projectedBytes?: number;
}

export interface PluginFilesExportBlobOptions {
  suggested_filename?: string;
}

export interface PluginFilesOpenFileOptions {
  extensions: string[];
  max_bytes?: number;
  /** 插件自定义标题；省略时由宿主按当前语言提供。 */
  title?: string;
}

export type PluginFilesExportBlobResult =
  | { cancelled: true }
  | { cancelled: false; bytes_written: number };

export type PluginFilesOpenFileResult =
  | { cancelled: true }
  | { cancelled: false; file: PluginWorkspaceBlobRef };

export type PluginNetResponseType = "text" | "json" | "base64" | "blob";
export type PluginNetBodyEncoding = "utf8" | "base64" | "binary_base64";

export interface PluginNetFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /**
   * 请求体编码。默认 `utf8` 原样发送。
   * `base64` / `binary_base64`：Host 先按标准 Base64 解码再按字节发出（multipart / 图片上传）。
   * 解码后上限 32 MiB。
   */
  body_encoding?: PluginNetBodyEncoding;
  response_type?: PluginNetResponseType;
  timeout_ms?: number;
  /** 单次响应上限；Host 硬上限仍然生效。 */
  max_bytes?: number;
}

interface PluginNetResponseBase {
  status: number;
  headers: Record<string, string>;
}

export type PluginNetTextResponse = PluginNetResponseBase & {
  body_type: "text";
  body: string;
};

export type PluginNetJsonResponse<T = unknown> = PluginNetResponseBase & {
  body_type: "json";
  body: T;
};

export type PluginNetBase64Response = PluginNetResponseBase & {
  body_type: "base64";
  body: string;
};

export type PluginNetBlobResponse = PluginNetResponseBase & {
  body_type: "blob_ref";
  blob: PluginWorkspaceBlobRef;
};

export type PluginNetFetchResponse<T = unknown> =
  | PluginNetTextResponse
  | PluginNetJsonResponse<T>
  | PluginNetBase64Response
  | PluginNetBlobResponse;

export interface PluginNetApi {
  fetch(url: string, options?: PluginNetFetchOptions): Promise<PluginNetFetchResponse>;
}

export interface PluginHostServicesApi {
  invoke<T = unknown>(
    serviceId: string,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T>;
}

export type PluginWorkerTarget =
  | string
  | { worker_id: string; service_id?: never }
  | { service_id: string; worker_id?: never };

export interface PluginWorkerInvokeOptions {
  timeout_ms?: number;
  policy?: "sandbox" | "trusted" | "unrestricted";
}

export interface PluginWorkerInvokeResult<T = unknown> {
  request_id: string;
  output?: T;
  artifacts?: Array<Record<string, unknown>>;
}

export interface PluginWorkerInvocation<T = unknown> {
  request_id: string;
  result: Promise<PluginWorkerInvokeResult<T>>;
}

/**
 * `worker.status` 的状态。`queued`：bridge 已接收、宿主尚未登记（紧跟 invoke 查询会短暂落在这里）；
 * `unknown`：request_id 不属于本 Surface 的任何调用。
 */
export type PluginWorkerRequestState =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "unknown";

/**
 * @since 0.4.5 `worker.progress` 事件载荷：Worker 在一次调用中报的进度（`context.progress`）。
 * 只发给发起这次调用的界面实例；`request_id` 是 `worker.invokeCancelable` 返回的那个。
 * 宿主每次调用每 100 ms 最多投一条，窗口内多出的丢弃，最后一条不保证送达；不补发。
 */
export interface PluginWorkerProgressEvent {
  request_id: string;
  worker_id: string;
  /** 0 到 1。 */
  progress: number;
  message: string | null;
}

export interface PluginWorkerStatus<T = unknown> {
  request_id: string;
  state: PluginWorkerRequestState;
  output?: T;
  error?: { code: string; message: string };
}

export interface PluginCaptureOutput {
  blob: Blob;
  width: number;
  height: number;
}

export interface PluginAgentTriggerOptions {
  message: string;
  capture_provider_id?: string;
}

export interface PluginAgentTriggerResult {
  trigger_id: string;
  thread_id: string;
  sent: true;
}

/**
 * @since 0.4.5 以用户名义发起 Agent Lite 对话（需要 `agent.lite`；侧栏面板、整页、独立窗口可用）。
 * 每轮固定按 Agent Lite 跑，照常走用户的审批设置，插件不能代批；进度经 `events.on("agent.lite.run")` 推送。
 */
export interface PluginAgentLiteApi {
  /** 被拒返回错误码（如 `PLUGIN_AGENT_LITE_REJECTED`）；窗口里主窗口不可用时 `PLUGIN_AGENT_LITE_UNAVAILABLE`。 */
  send(options: PluginAgentLiteSendOptions | string): Promise<PluginAgentLiteSendResult>;
  /** 只能停本插件发起、正在跑或排队中的那一轮。 */
  stop(threadId: string): Promise<{ stopped: boolean }>;
  threads: {
    /** 只列本插件建的对话。 */
    list(): Promise<{ threads: PluginAgentLiteThread[] }>;
    /** 只能读本插件建的对话，否则 `PLUGIN_WORKSPACE_PERMISSION_DENIED`。 */
    get(
      threadId: string,
      options?: PluginAgentLiteMessagesOptions,
    ): Promise<PluginAgentLiteMessagePage>;
  };
  models: { list(): Promise<{ models: PluginAgentLiteModel[] }> };
  projects: { list(): Promise<{ projects: PluginAgentLiteProject[] }> };
  /** 把主窗口切到这条对话；须在用户点击内经 SDK 调用，否则 `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`。 */
  reveal(threadId: string): Promise<Record<string, never>>;
}

/** @since 0.4.5 本月额度与用量，各方法需要对应权限；额度刷新后推 `account.changed`。 */
export interface PluginAccountApi {
  /** 需要 `account.balance`。 */
  balance: { get(): Promise<PluginAccountBalance> };
  usage: {
    /** 需要 `account.usage.models`。 */
    byModel(): Promise<PluginAccountUsageByModel>;
    /** 需要 `account.usage`。 */
    get(): Promise<PluginAccountUsage>;
  };
}

/**
 * @since 0.4.5 独立窗口 API。只能打开 manifest `contributions.windows` 声明过的窗口；
 * `open` / `focus` 必须在用户点击内经 SDK 调用（宿主经浏览器核实，插件自报不算数）。标题由宿主强制加「插件名 · 」前缀。
 */
export interface PluginWindowApi {
  open(windowId: string): Promise<PluginWindowOpenResult>;
  /** 省略句柄时关闭当前窗口。 */
  close(windowHandle?: PluginWindowHandle): Promise<null>;
  focus(windowHandle: PluginWindowHandle): Promise<null>;
  /** 只设置标题后半段，最多 80 字。 */
  setTitle(title: string): Promise<null>;
  /** 切换到 manifest `layouts[]` 声明过的布局，返回实际尺寸。 */
  setLayout(layoutId: string): Promise<{ size: PluginWindowSize }>;
  /** 无边框窗口（chrome: "none"）在 pointerdown 内调用以拖动窗口。 */
  startDragging(): Promise<null>;
  capabilities(): Promise<PluginWindowCapabilities>;
  /**
   * 把当前窗口移到指定显示器的指定位置（仅窗口内）。需要用户授予 `ui.window.position`，
   * 否则 `PLUGIN_WINDOW_PERMISSION_DENIED`（撤销后立即生效）。宿主把窗口夹紧到可见工作区；
   * 每个窗口每秒最多 4 次，超出 `PLUGIN_WINDOW_RATE_LIMITED`；用户拖动窗口后 30 秒内
   * 必须在用户手势里经 SDK 调用（宿主经浏览器核实，插件自报不算数），否则
   * `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`；序号不存在时 `PLUGIN_WINDOW_DISPLAY_NOT_FOUND`。
   */
  setPosition(position: PluginWindowPosition): Promise<null>;
  /** 列出显示器（仅窗口内）。需要 `ui.window.position`，否则 `PLUGIN_WINDOW_PERMISSION_DENIED`。 */
  displays(): Promise<PluginWindowDisplay[]>;
  on<K extends keyof PluginWindowEventMap>(
    name: K,
    listener: (payload: PluginWindowEventMap[K]) => void,
  ): () => void;
}

/** @since 0.4.5 个人信息条贡献（`contributions.profile_items`）。 */
export interface PluginProfileApi {
  /** 状态文字最多 48 字；空串清除。 */
  setStatus(itemId: string, text: string): Promise<null>;
}

/** @since 0.4.5 可以收发窗口间消息的 surface 种类。 */
export type PluginSurfaceKind = "workspace" | "window" | "page" | "topbar" | "editor";

/** @since 0.4.5 `surface.postMessage` 的目标：同插件的全部其他 surface，或某一种。 */
export type PluginSurfaceMessageTarget = "all" | PluginSurfaceKind;

/** @since 0.4.5 可发送的数据：只接受 JSON 能原样往返的值。 */
export type PluginJsonValue =
  | null
  | boolean
  | number
  | string
  | PluginJsonValue[]
  | { [key: string]: PluginJsonValue };

/** @since 0.4.5 发送方身份，由宿主填写，插件无法伪造。 */
export interface PluginSurfaceMessageSender {
  surface_kind: PluginSurfaceKind;
  /** 发送方是插件窗口时为它的句柄，可直接用于回信。 */
  window_handle?: PluginWindowHandle;
}

/** @since 0.4.5 `surface.message` 事件载荷。 */
export interface PluginSurfaceMessage<T extends PluginJsonValue = PluginJsonValue> {
  from: PluginSurfaceMessageSender;
  data: T;
}

/** @since 0.4.5 */
export interface PluginSurfacePostMessageOptions {
  /** 只在 target 为 "window" 时允许：只发给这一个窗口。 */
  window_handle?: PluginWindowHandle;
}

/**
 * @since 0.4.5 窗口间通信（W4）。只在同一插件的 surface 之间转发，不回送给发送方自己；
 * 单条 ≤ 64 KiB（JSON），每插件每秒 ≤ 60 条；目标不存在时静默丢弃。
 */
export interface PluginSurfaceApi {
  postMessage(
    target: PluginSurfaceMessageTarget,
    data: PluginJsonValue,
    options?: PluginSurfacePostMessageOptions,
  ): Promise<Record<string, never>>;
  onMessage(listener: (message: PluginSurfaceMessage) => void): () => void;
}

/** @since 0.4.6 `chat.insertChip` 的参数；超限拒绝（`PLUGIN_CHAT_CHIP_TOO_LARGE`），不截断。 */
export interface PluginChatInsertChipOptions {
  /** `contributions.chat_chips[].id`，必须已声明，否则 `PLUGIN_CHAT_CHIP_NOT_DECLARED`。 */
  chip: string;
  /** 覆盖显示文字，最多 40 字；省略用声明的 title。 */
  label?: string;
  /** 插件自己的引用值，最多 256 字；模型和插件 Worker 能看到。 */
  ref?: string;
  /** 覆盖声明里的 `content.text`，最多 2000 字；模型能看到。 */
  text?: string;
  /** 包内路径（`payload/` 下），最多 10 个；随包裹作为普通附件放入。 */
  files?: string[];
}

/** @since 0.4.6 `chat.insertChip` 的结果：包裹已放进输入框（不会自动发送）。 */
export interface PluginChatInsertChipResult {
  inserted: true;
}

/** `chat.startChipDrag` 的包裹：`chip` 是 manifest 里声明的包裹 id，其余字段覆盖声明里的默认值。 */
export interface PluginChatChipDragOptions {
  chip: string;
  label?: string;
  ref?: string;
  text?: string;
  files?: string[];
}

/** 拖拽结束（松手、Esc、失焦、超时）后的结果：包裹是否进了输入框。 */
export interface PluginChatChipDragResult {
  inserted: boolean;
}

/**
 * @since 0.4.6 只在示例卡查看浮层里可用；其余位置 `context()` 为 `null`，`apply()` 被宿主拒绝
 * （`PLUGIN_WORKSPACE_PERMISSION_DENIED`）。关闭浮层用 `ui.close()`。
 */
export interface PluginStarterViewApi {
  /** 浮层上下文；须先 `ready()`。不在浮层里时为 `null`。 */
  context(): StarterViewContext | null;
  /**
   * 执行打开浮层的那张卡的动作（和用户点卡片一样：填入、发送、调用或放入），执行后宿主关闭浮层。
   * 不能指定别的卡；每个浮层只认一次，同一浮层再次调用报 `PLUGIN_WORKSPACE_NOT_ACTIVE`。须在用户点击内调用，否则
   * `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`；卡片已消失或过期 `PLUGIN_STARTER_VIEW_CARD_NOT_FOUND`；
   * 插件已停用 `PLUGIN_STARTER_VIEW_PLUGIN_DISABLED`；卡上已不再声明 view `PLUGIN_STARTER_VIEW_NOT_DECLARED`。
   */
  apply(): Promise<PluginStarterViewApplyResult>;
}

/**
 * @since 0.4.6 对话包裹。不要权限；须在用户点击内经 SDK 调用（宿主经浏览器核实，插件自报不算数），
 * 否则 `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`。
 */
export interface PluginChatApi {
  /**
   * 把声明过的包裹放进输入框：插件面板对应的对话所在的栏，否则当前聚焦栏；哪栏都没有输入框时
   * `PLUGIN_CHAT_CHIP_NO_COMPOSER`。插件已停用 `PLUGIN_CHAT_CHIP_PLUGIN_DISABLED`；路径越界、不在包内
   * `PLUGIN_CHAT_CHIP_RESOURCE_INVALID`。
   */
  insertChip(options: PluginChatInsertChipOptions): Promise<PluginChatInsertChipResult>;
  /**
   * 在 `pointerdown` 里调用，把这次按下变成“把包裹拖进主窗口输入框”。必须由用户手势触发，
   * 否则 `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`；包裹未声明时 `PLUGIN_CHAT_CHIP_NOT_DECLARED`。
   * Promise 在拖拽结束后才结束；松手在输入框外、Esc、切走窗口或超时都得到 `inserted: false`。
   */
  startChipDrag(
    pointerEvent: PointerEvent,
    options: PluginChatChipDragOptions,
  ): Promise<PluginChatChipDragResult>;
}

export type PluginEditorMode = "readonly" | "readwrite";

/** 宿主读盘后交给编辑器的文档：只有 blob 与文件名，永远不含路径。 */
export interface PluginEditorDocument {
  document: PluginWorkspaceBlobRef;
  display_name: string;
  mode: PluginEditorMode;
}

/** `editor.saveDocument` 的结果。 */
export interface PluginEditorSaveResult {
  saved: boolean;
  size_bytes: number;
}

export interface PluginEditorApi {
  /** 仅在编辑器位置（`contributions.editors`）可用；其余位置返回权限拒绝。 */
  readDocument(): Promise<PluginEditorDocument>;
  /**
   * 把内容写回打开的文件（不能指定路径）。需要 `mode: "readwrite"` 且用户授予
   * `editor.write_document`，否则 `PLUGIN_EDITOR_WRITE_DENIED`；文件被别处改过时
   * `PLUGIN_EDITOR_WRITE_CONFLICT`（不会覆盖），此时应提示用户并重新 `readDocument()`。
   */
  saveDocument(content: string | Blob | ArrayBuffer | Uint8Array): Promise<PluginEditorSaveResult>;
  /** 用户在宿主里按保存（Ctrl+S / 工具栏）时触发；插件应调用 `saveDocument`。 */
  onSaveRequested(listener: () => void): () => void;
}

export interface StablEdgePluginApi {
  ready(): Promise<PluginWorkspaceContext>;
  /** 插件私有词表；宿主语言变化时自动刷新。禁止用它读宿主词条。 */
  i18n: {
    readonly locale: string;
    t(key: string, fallback?: string): string;
    messages(): Record<string, string>;
    onChange(listener: (snapshot: PluginI18nSnapshot) => void): () => void;
  };
  context: {
    publish(snapshot: PluginWorkspaceContextSnapshot): Promise<{ version: number }>;
  };
  agent: {
    trigger(options: PluginAgentTriggerOptions | string): Promise<PluginAgentTriggerResult>;
    /** @deprecated 使用 trigger() 接入主对话。 */
    request(): Promise<{ request_id: string; migrated_to_chat: true }>;
    /** @deprecated 旧 Agent 订阅入口。 */
    subscribe(): Promise<{ subscribed: false; migrated_to_chat: true }>;
    /** @since 0.4.5 旧版宿主不提供；调用前先判断是否存在。 */
    lite?: PluginAgentLiteApi;
  };
  events: {
    /**
     * 订阅宿主事件。收 `worker.progress` 时先用 `worker.invokeCancelable` 拿 `request_id`，
     * 再按它过滤（载荷类型见 {@link PluginWorkerProgressEvent}）：
     * ```ts
     * const call = stabledgePlugin().worker.invokeCancelable("ocr", "ocr.recognize", input);
     * const off = stabledgePlugin().events.on("worker.progress", (payload) => {
     *   const event = payload as PluginWorkerProgressEvent;
     *   if (event.request_id !== call.request_id) return;
     *   // 更新进度条；用完后 off()。
     * });
     * ```
     */
    on(name: string, listener: (payload: unknown) => void): () => void;
    emit(name: string, payload?: unknown): Promise<null>;
  };
  storage: {
    get<T = unknown>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<null>;
    delete(key: string): Promise<null>;
    getUsage(): Promise<PluginWorkspaceStorageUsage>;
    blob: {
      put(source: Blob, options?: PluginWorkspaceBlobPutOptions): Promise<PluginWorkspaceBlobRef>;
      delete(blobId: string): Promise<null>;
      list(): Promise<PluginWorkspaceBlobRef[]>;
      /** 通过持久化 blob_id 获取当前会话可用的 src。不要持久化旧 src。 */
      resolve(blobId: string): Promise<PluginWorkspaceBlobRef>;
    };
  };
  files: {
    exportBlob(
      blob: string | PluginWorkspaceBlobRef,
      options?: PluginFilesExportBlobOptions,
    ): Promise<PluginFilesExportBlobResult>;
    openFile(options: PluginFilesOpenFileOptions): Promise<PluginFilesOpenFileResult>;
  };
  worker: {
    invoke<T = unknown>(
      target: PluginWorkerTarget,
      operation: string,
      input?: unknown,
      options?: PluginWorkerInvokeOptions,
    ): Promise<PluginWorkerInvokeResult<T>>;
    invokeCancelable<T = unknown>(
      target: PluginWorkerTarget,
      operation: string,
      input?: unknown,
      options?: PluginWorkerInvokeOptions,
    ): PluginWorkerInvocation<T>;
    status<T = unknown>(requestId: string): Promise<PluginWorkerStatus<T>>;
    cancel(requestId: string): Promise<{ request_id: string; cancelled: boolean }>;
  };
  services: PluginHostServicesApi;
  net: PluginNetApi;
  ui: {
    setTitle(title: string): Promise<null>;
    setDirty(dirty: boolean): Promise<null>;
    requestPlacement(placement: PluginWorkspacePlacement): Promise<null>;
    /** 须由用户点击触发：宿主经浏览器核实点击、插件自报不算数，且有频率限制，超出返回 `PLUGIN_WORKSPACE_RATE_LIMITED`。 */ openExternal(url: string): Promise<null>;
    capture: {
      register(
        providerId: string,
        provider: () => Promise<Blob | PluginCaptureOutput> | Blob | PluginCaptureOutput,
      ): () => void;
      capture(providerId: string): Promise<{
        ref: PluginWorkspaceBlobRef;
        width: number;
        height: number;
      }>;
    };
    close(): Promise<null>;
  };
  /** @since 0.4.5 旧版宿主不提供；调用前先判断是否存在。 */
  window?: PluginWindowApi;
  /** @since 0.4.5 旧版宿主不提供；调用前先判断是否存在。 */
  profile?: PluginProfileApi;
  /** @since 0.4.5 窗口间通信；旧版宿主不提供，调用前先判断是否存在。 */
  surface?: PluginSurfaceApi;
  /** @since 0.4.6 对话包裹；旧版宿主不提供，调用前先判断是否存在。 */
  chat?: PluginChatApi;
  /** @since 0.4.6 示例卡查看浮层；旧版宿主不提供，调用前先判断是否存在。 */
  starterView?: PluginStarterViewApi;
  /** @since 0.4.5 旧版宿主不提供；调用前先判断是否存在。 */
  editor?: PluginEditorApi;
  /** @since 0.4.5 旧版宿主不提供；调用前先判断是否存在。 */
  account?: PluginAccountApi;
}

declare global {
  interface Window {
    readonly stabledgePlugin: StablEdgePluginApi;
  }
}

export function stabledgePlugin(): StablEdgePluginApi {
  if (!window.stabledgePlugin) {
    throw new Error("StablEdge Plugin Workspace runtime is not available");
  }
  return window.stabledgePlugin;
}
