import readline from "node:readline";
import { randomUUID } from "node:crypto";
import { createProgressReporter } from "./progress";
import type { WorkerNetFetchRequest, WorkerNetFetchResponse } from "./net";
import type { JsonValue } from "./types";

export type { WorkerNetFetchRequest, WorkerNetFetchResponse } from "./net";
export type { WorkerProgressNotification, WorkerProgressReporter } from "./progress";
export type { JsonValue, WorkerBlobRef } from "./types";

export interface WorkerIdentity {
  plugin_id: string;
  plugin_version: string;
  worker_id: string;
}

export type WorkerHostMethod =
  | "host.fs.stat"
  | "host.fs.read"
  | "host.net.fetch"
  | "host.blob.read"
  | "host.blob.delete"
  | "host.kv.get"
  | "host.kv.set"
  | "host.kv.delete"
  | "host.kv.list"
  | "host.agent.context.get"
  | "host.schedule.upsert"
  | "host.schedule.remove"
  | "host.schedule.pause"
  | "host.service.invoke";

export interface WorkerScheduleUpsert {
  trigger_id: string;
  interval_seconds?: number;
  next_run_at?: number;
  enabled?: boolean;
  input?: { [key: string]: JsonValue };
  cursor?: JsonValue;
}

export type WorkerScheduleState = {
  [key: string]: JsonValue;
  trigger_id: string;
  enabled: boolean;
  paused: boolean;
  interval_seconds: number | null;
  next_run_at: number | null;
  failure_count: number;
  backoff_until: number | null;
  last_error_code: string | null;
};

export interface WorkerBlobReadResult {
  [key: string]: JsonValue;
  data_base64: string;
  eof: boolean;
}

/** `host.kv.list` 的一项：只有键名、大小（字节）与更新时间（Unix 秒），不带值。 */
export interface WorkerKvItem {
  [key: string]: JsonValue;
  key: string;
  size_bytes: number;
  updated_at: number;
}

export interface WorkerKvListRequest {
  prefix?: string;
  cursor?: string | null;
  /** 默认 100，最大 500。 */
  limit?: number;
}

export interface WorkerKvListResult {
  [key: string]: JsonValue;
  items: WorkerKvItem[];
  /** 为 `null` 表示已到末尾；否则原样传回 `cursor` 取下一页。 */
  next_cursor: string | null;
}

/**
 * `host.agent.context.get` 的结果：本次 Agent 调用绑定的界面会话，以及该会话里界面发布的最新快照。
 * 只在 Agent 带界面绑定调 Worker 的那次调用处理期间可用。
 */
export interface WorkerAgentContext {
  [key: string]: JsonValue;
  thread_id: string | null;
  workspace_id: string;
  workspace_instance_id: string;
  /** Agent 绑定时看到的快照版本；与 `snapshot.version` 不同说明界面之后又发布过。 */
  snapshot_version: number;
  skill_name: string;
  snapshot: {
    [key: string]: JsonValue;
    version: number;
    value: JsonValue;
    /** Unix 秒。 */
    published_at: number;
    size_bytes: number;
  };
}

export type WorkerEventKind = "sse" | "websocket" | "webhook";

export interface WorkerEventEnvelope {
  [key: string]: JsonValue;
  channel_id: string;
  kind: WorkerEventKind;
  received_at: number;
  event: {
    [key: string]: JsonValue;
    type: string;
    id: string | null;
    data: JsonValue;
  };
}

export interface WorkerOperationContext {
  identity: WorkerIdentity;
  signal: AbortSignal;
  /**
   * 报本次调用的进度（0.4.5）。只有界面实例发起的调用会收到，宿主每次调用每 100 ms 最多投
   * 一条，超出的丢弃，最后一条不保证送达；不延长调用超时。`value` 非有限数按 0、越界被钳到
   * [0,1]；`message` 按字符截到 1024。见 `progress.ts`。
   */
  progress(value: number, message?: string): void;
  callHost(
    method: "host.schedule.upsert",
    params: WorkerScheduleUpsert,
  ): Promise<WorkerScheduleState>;
  callHost(
    method: "host.schedule.pause",
    params: { trigger_id: string; paused: boolean },
  ): Promise<WorkerScheduleState>;
  callHost(
    method: "host.schedule.remove",
    params: { trigger_id: string },
  ): Promise<{ removed: boolean; trigger_id: string }>;
  callHost(
    method: "host.net.fetch",
    params: WorkerNetFetchRequest,
  ): Promise<WorkerNetFetchResponse>;
  callHost(
    method: "host.blob.read",
    params: { blob_id: string; offset: number; length: number },
  ): Promise<WorkerBlobReadResult>;
  callHost(method: "host.blob.delete", params: { blob_id: string }): Promise<{ deleted: boolean }>;
  callHost(method: "host.kv.get", params: { key: string }): Promise<{ value: JsonValue }>;
  callHost(
    method: "host.kv.set",
    params: { key: string; value: JsonValue },
  ): Promise<{ stored: boolean }>;
  callHost(method: "host.kv.delete", params: { key: string }): Promise<{ deleted: boolean }>;
  callHost(method: "host.kv.list", params: WorkerKvListRequest): Promise<WorkerKvListResult>;
  callHost(
    method: "host.agent.context.get",
    params: Record<string, never>,
  ): Promise<WorkerAgentContext>;
  callHost<T extends JsonValue = JsonValue>(
    method: WorkerHostMethod,
    params: JsonValue,
  ): Promise<T>;
}

export interface WorkerDefinition {
  operations: Record<
    string,
    (input: JsonValue, context: WorkerOperationContext) => JsonValue | Promise<JsonValue>
  >;
  health?: () =>
    | { status: "ready" | "degraded"; detail?: string }
    | Promise<{ status: "ready" | "degraded"; detail?: string }>;
  shutdown?: (reason?: string) => void | Promise<void>;
  runtimeVersion?: string;
}

const WORKER_PROTOCOL_VERSION = "2.0";
const WORKER_FEATURES = ["cancel", "host-broker"] as const;

export interface WorkerHandshake {
  plugin_id: string;
  worker_id: string;
  protocol_version: string;
  methods: string[];
  features: string[];
  runtime_version: string;
}

export function buildWorkerHandshake(
  identity: WorkerIdentity,
  definition: WorkerDefinition,
): WorkerHandshake {
  return {
    plugin_id: identity.plugin_id,
    worker_id: identity.worker_id,
    protocol_version: WORKER_PROTOCOL_VERSION,
    // Host 将握手 methods 作为业务 operation allowlist；生命周期 RPC 由本 SDK 内部处理。
    methods: Object.keys(definition.operations).sort(),
    features: [...WORKER_FEATURES],
    runtime_version: definition.runtimeVersion ?? process.version,
  };
}

interface RpcRequest {
  jsonrpc: "2.0";
  id?: string;
  method: string;
  params?: Record<string, JsonValue>;
}

interface PendingCall {
  resolve: (value: JsonValue) => void;
  reject: (error: Error) => void;
}

export function runNodeWorker(definition: WorkerDefinition): void {
  let identity: WorkerIdentity | null = null;
  const active = new Map<string, AbortController>();
  const pending = new Map<string, PendingCall>();
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
  const reply = (id: string, result: unknown) => send({ jsonrpc: "2.0", id, result });
  const fail = (id: string, error: unknown) =>
    send({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32000,
        message: error instanceof Error ? error.message : String(error),
      },
    });

  const callHost = <T extends JsonValue>(method: WorkerHostMethod, params: unknown): Promise<T> => {
    const id = `worker:${randomUUID()}`;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
      });
      send({ jsonrpc: "2.0", id, method, params });
    });
  };

  lines.on("line", (line) => {
    void (async () => {
      const message = JSON.parse(line) as RpcRequest & {
        result?: JsonValue;
        error?: { message?: string };
      };
      if (!message.method && message.id) {
        const waiter = pending.get(message.id);
        if (!waiter) return;
        pending.delete(message.id);
        if (message.error) waiter.reject(new Error(message.error.message ?? "Host request failed"));
        else waiter.resolve(message.result ?? null);
        return;
      }
      if (message.method === "$/cancelRequest") {
        const id = String(message.params?.id ?? "");
        active.get(id)?.abort();
        return;
      }
      if (!message.id) return;
      try {
        if (message.method === "worker.initialize") {
          identity = {
            plugin_id: String(message.params?.plugin_id ?? ""),
            plugin_version: String(message.params?.plugin_version ?? ""),
            worker_id: String(message.params?.worker_id ?? ""),
          };
          reply(message.id, buildWorkerHandshake(identity, definition));
        } else if (message.method === "worker.health") {
          reply(message.id, (await definition.health?.()) ?? { status: "ready" });
        } else if (message.method === "worker.invoke") {
          if (!identity) throw new Error("WORKER_NOT_INITIALIZED");
          const operation = String(message.params?.operation ?? "");
          const handler = definition.operations[operation];
          if (!handler) throw new Error(`WORKER_METHOD_NOT_FOUND:${operation}`);
          const controller = new AbortController();
          active.set(message.id, controller);
          try {
            const output = await handler(message.params?.input ?? null, {
              identity,
              signal: controller.signal,
              callHost,
              progress: createProgressReporter(message.id, send),
            });
            reply(message.id, { output });
          } finally {
            active.delete(message.id);
          }
        } else if (message.method === "worker.shutdown") {
          await definition.shutdown?.(String(message.params?.reason ?? ""));
          reply(message.id, { accepted: true });
          lines.close();
        } else {
          throw new Error(`WORKER_METHOD_NOT_FOUND:${message.method}`);
        }
      } catch (error) {
        fail(message.id, error);
      }
    })().catch((error) => console.error(error));
  });
}
