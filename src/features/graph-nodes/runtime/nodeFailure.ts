/**
 * 节点失败原因的结构化读取与一行描述（LLM / Agent 节点共用）。
 *
 * 服务端错误帧约定（DAB 字段，缺字段时降级）：`code`、`message`、`status`，
 * 以及可选的 `elapsed_ms`（已运行毫秒）、`layer`（`dab` / `mh` / `upstream`，哪一层超时）、
 * `limit_ms`（那一层的上限）。带 `layer` 的超时码会转成 `NodeRuntimeTimeoutError`，
 * 让运行记录记成 timeout 并写清是哪一层，而不是笼统的失败或取消。
 */
import { NodeRuntimeTimeoutError, type NodeTimeoutLayer } from "./nodeRuntime";

const SERVER_TIMEOUT_LAYERS: ReadonlySet<string> = new Set<NodeTimeoutLayer>([
  "dab",
  "mh",
  "upstream",
]);
const TIMEOUT_CODE_MARK = "TIMEOUT";
/** cause 链最多展开几层，防环。 */
const CAUSE_DEPTH_MAX = 4;
const CAUSE_JOINER = " ← ";

export interface NodeErrorFrame {
  code: string;
  message: string;
  status: number | null;
  elapsedMs: number | null;
  layer: NodeTimeoutLayer | null;
  limitMs: number | null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function count(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : null;
}

/** 读出错误帧里与诊断有关的字段；不认识的字段一律忽略。 */
export function readNodeErrorFrame(frame: Record<string, unknown>): NodeErrorFrame {
  const layer = text(frame.layer);
  return {
    code: text(frame.code),
    message: text(frame.message) || text(frame.detail),
    status: count(frame.upstream_http_status) ?? count(frame.status),
    elapsedMs: count(frame.elapsed_ms),
    layer: SERVER_TIMEOUT_LAYERS.has(layer) ? (layer as NodeTimeoutLayer) : null,
    limitMs: count(frame.limit_ms),
  };
}

/** 服务端某一层超时：码里带 TIMEOUT 且说明了是哪一层。上限缺省时用已运行时长代替。 */
export function serverTimeoutOf(frame: NodeErrorFrame): NodeRuntimeTimeoutError | null {
  if (!frame.layer || !frame.code.toUpperCase().includes(TIMEOUT_CODE_MARK)) return null;
  const limit = frame.limitMs ?? frame.elapsedMs;
  if (limit === null) return null;
  return new NodeRuntimeTimeoutError(limit, frame.layer);
}

/** 写进日志的一行：`code · HTTP status · layer=… · limit=…ms · elapsed=…ms · message`。 */
export function formatNodeErrorFrame(frame: NodeErrorFrame): string {
  return [
    frame.code,
    frame.status === null ? "" : `HTTP ${frame.status}`,
    frame.layer ? `layer=${frame.layer}` : "",
    frame.limitMs === null ? "" : `limit=${frame.limitMs}ms`,
    frame.elapsedMs === null ? "" : `elapsed=${frame.elapsedMs}ms`,
    frame.message,
  ]
    .filter(Boolean)
    .join(" · ");
}

function ownDetail(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const record = error as Error & { code?: unknown; httpStatus?: unknown; detail?: unknown };
  const detail =
    record.detail && typeof record.detail === "object"
      ? (record.detail as Record<string, unknown>)
      : null;
  const code = text(record.code) || text(detail?.code);
  const status = count(record.httpStatus);
  const prefix = [code, status === null ? "" : `HTTP ${status}`].filter(Boolean).join(" ");
  const message = error.message || text(detail?.message);
  return prefix && !message.includes(prefix) ? `${prefix}: ${message}` : message;
}

/** 错误连同 cause 链写成一行，外层的友好提示不再盖住真实原因。 */
export function describeNodeError(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current !== undefined && depth < CAUSE_DEPTH_MAX; depth += 1) {
    const detail = ownDetail(current);
    if (detail && !parts.includes(detail)) parts.push(detail);
    current = current instanceof Error ? current.cause : undefined;
  }
  return parts.join(CAUSE_JOINER);
}
