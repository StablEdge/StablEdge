/** 超时上限从哪里来：节点配置里填的，还是 registry 的缺省值。 */
export type NodeTimeoutSource = "config" | "registry";

export interface NodeRuntimePolicy {
  timeoutMs?: number;
  /** 只用于日志；缺省视为不知道来源。 */
  timeoutSource?: NodeTimeoutSource;
  maxAttempts: number;
  retryDelayMs: number;
}

/**
 * 超时发生在哪一层：`node` 是前端节点策略，其余来自服务端错误帧的 `layer`
 * 字段（DAB 约定：`dab` / `mh` / `upstream`）。
 */
export type NodeTimeoutLayer = "node" | "dab" | "mh" | "upstream";

/** 节点里的长连接（agent 流等）被中止时告诉宿主的原因（对应宿主 StopReason）。 */
export type NodeAbortReason = "task_timeout" | "task_cancel";

export interface NodeArtifact {
  kind: string;
  uri: string;
  name?: string;
  mediaType?: string;
}

export interface NodeRunRecord {
  nodeId: string;
  nodeType: string;
  container: "flow" | "task";
  status: "succeeded" | "failed" | "cancelled";
  attempts: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  artifacts: NodeArtifact[];
  error?: string;
}

export class NodeRuntimeCancelledError extends Error {
  constructor() {
    super("node execution cancelled");
    this.name = "NodeRuntimeCancelledError";
  }
}

export class NodeRuntimeTimeoutError extends Error {
  readonly limitMs: number;
  readonly layer: NodeTimeoutLayer;

  constructor(timeoutMs: number, layer: NodeTimeoutLayer = "node") {
    super(`node execution timed out after ${timeoutMs}ms (layer=${layer})`);
    this.name = "NodeRuntimeTimeoutError";
    this.limitMs = timeoutMs;
    this.layer = layer;
  }
}

/** 运行时中止一次尝试时把原因放在 `signal.reason`；节点据此告诉宿主是超时还是取消。 */
export function nodeAbortReasonOf(signal: AbortSignal | undefined): NodeAbortReason {
  return signal?.reason instanceof NodeRuntimeTimeoutError ? "task_timeout" : "task_cancel";
}

export interface ExecuteNodeOptions {
  nodeId: string;
  nodeType: string;
  container: "flow" | "task";
  policy: NodeRuntimePolicy;
  cancelled: () => boolean;
  execute: (signal: AbortSignal) => Promise<Record<string, unknown>>;
  onRecord?: (record: NodeRunRecord) => void;
}

export async function executeNodeWithPolicy(
  options: ExecuteNodeOptions,
): Promise<Record<string, unknown>> {
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  const maxAttempts = Math.max(1, Math.min(6, Math.trunc(options.policy.maxAttempts)));
  let attempts = 0;
  let lastError: unknown;

  while (attempts < maxAttempts) {
    if (options.cancelled()) {
      const error = new NodeRuntimeCancelledError();
      emitRecord(options, started, startedAt, attempts, "cancelled", [], error.message);
      throw error;
    }
    attempts += 1;
    const controller = new AbortController();
    try {
      const result = await runAttempt(options, controller);
      const artifacts = normalizeArtifacts(result.artifacts);
      emitRecord(options, started, startedAt, attempts, "succeeded", artifacts);
      return result;
    } catch (error) {
      lastError = error;
      if (error instanceof NodeRuntimeCancelledError) {
        emitRecord(options, started, startedAt, attempts, "cancelled", [], error.message);
        throw error;
      }
      if (attempts >= maxAttempts) break;
      try {
        await cancellableDelay(options.policy.retryDelayMs * attempts, options.cancelled);
      } catch (delayError) {
        const message = delayError instanceof Error ? delayError.message : String(delayError);
        emitRecord(options, started, startedAt, attempts, "cancelled", [], message);
        throw delayError;
      }
    }
  }

  const message = lastError instanceof Error ? lastError.message : String(lastError);
  emitRecord(options, started, startedAt, attempts, "failed", [], message);
  throw lastError;
}

function runAttempt(
  options: ExecuteNodeOptions,
  controller: AbortController,
): Promise<Record<string, unknown>> {
  const timeoutMs = normalizeTimeout(options.policy.timeoutMs);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (operation: () => void) => {
      if (settled) return;
      settled = true;
      clearInterval(cancelTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      operation();
    };
    const abortWith = (error: Error) => {
      controller.abort(error);
      finish(() => reject(error));
    };
    const cancelTimer = setInterval(() => {
      if (options.cancelled()) abortWith(new NodeRuntimeCancelledError());
    }, 25);
    const timeoutTimer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => abortWith(new NodeRuntimeTimeoutError(timeoutMs)), timeoutMs);

    options.execute(controller.signal).then(
      (result) => finish(() => resolve(result)),
      (error) => finish(() => reject(error)),
    );
  });
}

async function cancellableDelay(delayMs: number, cancelled: () => boolean): Promise<void> {
  const deadline = Date.now() + Math.max(0, delayMs);
  while (Date.now() < deadline) {
    if (cancelled()) throw new NodeRuntimeCancelledError();
    await new Promise((resolve) => setTimeout(resolve, Math.min(25, deadline - Date.now())));
  }
}

function normalizeTimeout(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.max(1, Math.min(30 * 60 * 1000, Math.trunc(value)));
}

function normalizeArtifacts(value: unknown): NodeArtifact[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const artifact = item as Record<string, unknown>;
    if (typeof artifact.kind !== "string" || typeof artifact.uri !== "string") return [];
    return [
      {
        kind: artifact.kind,
        uri: artifact.uri,
        ...(typeof artifact.name === "string" ? { name: artifact.name } : {}),
        ...(typeof artifact.mediaType === "string" ? { mediaType: artifact.mediaType } : {}),
      },
    ];
  });
}

function emitRecord(
  options: ExecuteNodeOptions,
  started: number,
  startedAt: string,
  attempts: number,
  status: NodeRunRecord["status"],
  artifacts: NodeArtifact[],
  error?: string,
) {
  const finished = Date.now();
  options.onRecord?.({
    nodeId: options.nodeId,
    nodeType: options.nodeType,
    container: options.container,
    status,
    attempts,
    startedAt,
    finishedAt: new Date(finished).toISOString(),
    durationMs: Math.max(0, finished - started),
    artifacts,
    ...(error ? { error } : {}),
  });
}
