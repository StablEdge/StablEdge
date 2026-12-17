/**
 * 窗口中继的主窗口这一端（Q459，`docs/events.md` §2.57）。
 *
 * - 装上：先订阅 `plugin_window_relay_request`，再报 `ready` 记下代数；卸下（含 `pagehide`）用这个
 *   代数报 `offline`，迟到的旧 `offline` 不会卸掉重载后新装的中继（宿主按代数判）。
 * - 请求：按方法找 {@link pluginWindowRelayHandler} 登记的处理器，结论经 `respond` 回宿主。
 *   宿主说这条已作废（`delivered: false`，等满时限或主窗口重载过）而结论是一轮发出去了，就把
 *   这一轮停掉：窗口里的插件已被告知失败，不能留一轮没人知道的在跑（契约第 23 条）。
 * - 事件：`agent.lite.run` 只回推给发起过中继的窗口实例（{@link relayRunEventToPluginWindow}），
 *   `account.changed` 交宿主按授权投给全部窗口（{@link relayAccountChangedToPluginWindows}）。
 *
 * 请求载荷带消息正文：日志一律不打 `params`。
 */
import type { JsonValue } from "../../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_EVENT,
} from "../../../generated/pluginWorkspaceProtocol";
import { PLUGIN_ORIGIN_SURFACE } from "../../../entities/chat/pluginOrigin";
import { logger } from "../../../platform/log";
import {
  listenPluginWindowRelayRequest,
  PLUGIN_WINDOW_RELAY_OP as OP,
  pluginWindowRelayMain,
  type PluginWindowRelayError,
  type PluginWindowRelayMainRequest,
  type PluginWindowRelayMainResult,
  type PluginWindowRelayOutcome,
  type PluginWindowRelayRequestPayload,
} from "../../../platform/pluginWindowRelay";
import type { UnlistenFn } from "../../../platform/listen";
import {
  PLUGIN_WINDOW_RELAY_LOG_TAG as TAG,
  PLUGIN_WINDOW_RUN_STARTING_METHODS,
  RELAY_ERROR_DETAIL_KEYS,
  RELAY_KNOWN_INSTANCES_LIMIT,
  RELAY_RESULT_RUN_ID_KEY,
} from "./relayConstants";
import { pluginWindowRelayHandler, type PluginWindowRelayHandler } from "./relayHandlers";

const UNAVAILABLE = PLUGIN_WORKSPACE_ERROR.PLUGIN_AGENT_LITE_UNAVAILABLE;
const INVALID_REQUEST = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST;
const NO_HANDLER_MESSAGE = "the main window cannot serve this method yet";
const PAGEHIDE_EVENT = "pagehide";

export interface PluginWindowRelayMainDeps {
  main: (request: PluginWindowRelayMainRequest) => Promise<PluginWindowRelayMainResult>;
  listenRequests: (
    handler: (payload: PluginWindowRelayRequestPayload) => void,
  ) => Promise<UnlistenFn>;
  resolveHandler: (method: string) => PluginWindowRelayHandler | undefined;
  /** 送不回窗口的成功应答：按 run id 撤掉刚发起的那一轮（`stopPluginAgentLiteRunById`）。 */
  stopStaleRun: (pluginId: string, runId: string) => void;
  /** 页面卸载时回调；返回退订函数。单测注入。 */
  onPageHide?: (listener: () => void) => () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 处理器的返回值转成能过 IPC 的 JSON（`undefined` 记为 `null`）。 */
function toJson(value: unknown): JsonValue {
  if (value === undefined) return null;
  const parsed: JsonValue = JSON.parse(JSON.stringify(value)) ?? null;
  return parsed;
}

function relayDetails(value: unknown): PluginWindowRelayError["details"] {
  if (!isRecord(value)) return undefined;
  const kept: Record<string, string> = {};
  for (const key of RELAY_ERROR_DETAIL_KEYS) {
    const item = value[key];
    if (typeof item === "string") kept[key] = item;
  }
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** 处理器抛出的错误 → 结论里的 `error`；没有错误码的按无效请求。 */
export function relayErrorOutcome(error: unknown): PluginWindowRelayOutcome {
  const value = isRecord(error) ? error : {};
  const details = relayDetails(value.details);
  return {
    ok: false,
    error: {
      code: typeof value.code === "string" ? value.code : INVALID_REQUEST,
      message:
        typeof value.message === "string"
          ? value.message
          : error instanceof Error
            ? error.message
            : String(error),
      retryable: value.retryable === true,
      ...(details ? { details } : {}),
    },
  };
}

const NO_HANDLER_OUTCOME: PluginWindowRelayOutcome = {
  ok: false,
  error: { code: UNAVAILABLE, message: NO_HANDLER_MESSAGE, retryable: true },
};

function staleRunId(method: string, outcome: PluginWindowRelayOutcome): string | null {
  const key = RELAY_RESULT_RUN_ID_KEY[method];
  if (!outcome.ok || !key || !PLUGIN_WINDOW_RUN_STARTING_METHODS.has(method)) return null;
  const result = outcome.result;
  if (!isRecord(result)) return null;
  const runId = result[key];
  return typeof runId === "string" && runId ? runId : null;
}

/** 主窗口的中继宿主；同一时刻只有一个在跑（{@link startPluginWindowRelayMain}）。 */
class RelayMainHost {
  private epoch: number | null = null;
  private stopped = false;
  /** 发起过中继的窗口实例（插入序即先后序，超限淘汰最早的）。 */
  private readonly knownInstances = new Set<string>();

  constructor(private readonly deps: PluginWindowRelayMainDeps) {}

  setEpoch(epoch: number): void {
    this.epoch = epoch;
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  stop(): number | null {
    this.stopped = true;
    return this.epoch;
  }

  private remember(instanceId: string): void {
    this.knownInstances.delete(instanceId);
    this.knownInstances.add(instanceId);
    if (this.knownInstances.size <= RELAY_KNOWN_INSTANCES_LIMIT) return;
    const oldest = this.knownInstances.values().next().value;
    if (oldest !== undefined) this.knownInstances.delete(oldest);
  }

  async handle(payload: PluginWindowRelayRequestPayload): Promise<void> {
    this.remember(payload.instance_id);
    const outcome = await this.run(payload);
    // 送回宿主的调用本身抛错与 `delivered: false` 同样处理：窗口收不到这个结论，
    // 刚发起的一轮要撤掉，否则窗口被告知超时而那一轮还在跑。
    let delivered = false;
    try {
      const reply = await this.deps.main({
        op: OP.RESPOND,
        relay_id: payload.relay_id,
        outcome,
      });
      delivered = reply.delivered;
    } catch (error: unknown) {
      logger.warn(`${TAG} respond failed`, { method: payload.method, error: String(error) });
    }
    if (delivered) return;
    const runId = staleRunId(payload.method, outcome);
    if (runId) this.deps.stopStaleRun(payload.plugin_id, runId);
  }

  private async run(payload: PluginWindowRelayRequestPayload): Promise<PluginWindowRelayOutcome> {
    const handler = this.deps.resolveHandler(payload.method);
    if (!handler) return NO_HANDLER_OUTCOME;
    const params = isRecord(payload.params) ? payload.params : {};
    try {
      const result = await handler(payload.method, params, {
        pluginId: payload.plugin_id,
        workspaceId: payload.workspace_id,
        instanceId: payload.instance_id,
        granted: payload.granted,
        userActivated: payload.user_activated,
        surfaceKind: PLUGIN_ORIGIN_SURFACE.WINDOW,
      });
      return { ok: true, result: toJson(result) };
    } catch (error: unknown) {
      return relayErrorOutcome(error);
    }
  }

  knows(instanceId: string): boolean {
    return this.knownInstances.has(instanceId);
  }

  emit(event: string, instanceId: string | null, payload: unknown): void {
    if (this.stopped) return;
    const request: PluginWindowRelayMainRequest = {
      op: OP.EMIT,
      event,
      ...(instanceId === null ? {} : { instance_id: instanceId, payload: toJson(payload) }),
    };
    this.deps.main(request).catch((error: unknown) => {
      logger.warn(`${TAG} emit failed`, { event, error: String(error) });
    });
  }
}

let active: RelayMainHost | null = null;

function windowPageHide(listener: () => void): () => void {
  window.addEventListener(PAGEHIDE_EVENT, listener);
  return () => window.removeEventListener(PAGEHIDE_EVENT, listener);
}

/** 主窗口装上中继；返回卸下函数（报 `offline` 并退订）。重复调用会先卸掉上一个。 */
export function startPluginWindowRelayMain(deps: PluginWindowRelayMainDeps): () => void {
  active?.stop();
  const host = new RelayMainHost(deps);
  active = host;
  let offline = false;
  const goOffline = () => {
    if (offline) return;
    offline = true;
    const epoch = host.stop();
    if (active === host) active = null;
    if (epoch === null) return;
    deps.main({ op: OP.OFFLINE, epoch }).catch((error: unknown) => {
      logger.warn(`${TAG} offline failed`, { error: String(error) });
    });
  };

  // 包一层 Promise：订阅在非 Tauri 环境里可能同步抛错，也走下面的 catch。
  const unlisten = Promise.resolve()
    .then(() =>
      deps.listenRequests((payload) => {
        if (!host.isStopped) void host.handle(payload);
      }),
    )
    .then(async (dispose) => {
      if (host.isStopped) return dispose;
      const ready = await deps.main({ op: OP.READY });
      host.setEpoch(ready.epoch);
      // 报 ready 期间已经卸下：补报这一代的 offline。
      if (host.isStopped) {
        offline = false;
        goOffline();
      }
      return dispose;
    })
    .catch((error: unknown) => {
      logger.warn(`${TAG} install failed`, { error: String(error) });
      return null;
    });
  const offPageHide = (deps.onPageHide ?? windowPageHide)(goOffline);

  return () => {
    offPageHide();
    goOffline();
    void unlisten.then((dispose) => dispose?.());
  };
}

/** 生产依赖：宿主命令 + 处理器登记表；`stopStaleRun` 由调用方给（避免本模块依赖发送引擎）。 */
export function livePluginWindowRelayMainDeps(
  stopStaleRun: PluginWindowRelayMainDeps["stopStaleRun"],
): PluginWindowRelayMainDeps {
  return {
    main: pluginWindowRelayMain,
    listenRequests: listenPluginWindowRelayRequest,
    resolveHandler: pluginWindowRelayHandler,
    stopStaleRun,
  };
}

/**
 * `agent.lite.run` 回推给窗口（bridge 线的事件出口在主窗口里找不到这个实例时调）：只认发起过
 * 中继的窗口实例，宿主再按授权核一次。返回是否交给了宿主；`wirePayload` 是契约的 snake_case 形状。
 */
export function relayRunEventToPluginWindow(instanceId: string, wirePayload: unknown): boolean {
  if (!active || active.isStopped || !active.knows(instanceId)) return false;
  active.emit(PLUGIN_WORKSPACE_EVENT.AGENT_LITE_RUN, instanceId, wirePayload);
  return true;
}

/**
 * `account.changed` 投给持有 `account.*` 的全部窗口：目标由宿主按窗口会话定（没发起过中继的
 * 窗口也要收），载荷宿主固定成 `{}`。
 */
export function relayAccountChangedToPluginWindows(): void {
  if (!active || active.isStopped) return;
  active.emit(PLUGIN_WORKSPACE_EVENT.ACCOUNT_CHANGED, null, null);
}
