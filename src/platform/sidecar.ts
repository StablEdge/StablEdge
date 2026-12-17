// P1-5 Phase 3：sidecar HTTP 契约真相源消费入口。
//
// 本文件 **只做两件事**：
// 1) 暴露一组**类型导出**（`SidecarGet` / `SidecarPost` / `SidecarPut` /
//    `SidecarDelete` / `SidecarBody` / `SidecarSuccess` / `SidecarError`），
//    把 `@/generated/sidecar.ts` 里 `paths[path][method]` 的 `200 +
//    application/json` 响应 union 拆成 `ApiSuccess` 的 `data` 分支，
//    前端直接按 path + method 拿到生成类型；
// 2) 提供最小的 `sidecarFetch` 运行时封装——统一 Host 代发 + 统一判别
//    `success` 信封 + 统一 `json.error` 抛错（抛前经 `sidecarErrorObserver` 广播）——**不**兼容
//    SSE / 事件流（event / SSE 走各自专属入口，见 `docs/events.md`）。
//
// 设计纪律（与 `docs/工程化落地标准.md §2.3 / §2.5`、`docs/改造切片清单.md` 对 P1-5 Phase 3 的约束一致）：
// - 不把桌面后端 / SSE 流塞进同一抽象；不在运行时层做 path 参数替换魔法（调用方显式拼 URL）；
// - 不新增业务级错误分类，保留与历史 wire shape 一致的
//   `{ success: true, data }` / `{ success: false, error }` 判别。
import { invokeCommand } from "./invoke";
import { CMD } from "./commands";
import { notifySidecarHttpError } from "./sidecarErrorObserver";
import { expectSidecarNoContent, readSidecarEnvelope } from "./sidecarProtocol";
import type { paths } from "../generated/sidecar";

// ---------------------------------------------------------------------------
// Type-level helpers
// ---------------------------------------------------------------------------

type ApplicationJsonResponse<Op> = Op extends {
  responses: { 200: { content: { "application/json": infer T } } };
}
  ? T
  : never;

type SuccessVariant<T> = T extends { success: true } ? T : never;

type SuccessData<T> = T extends { data: infer D } ? D : never;

type OperationData<Op> = SuccessData<SuccessVariant<ApplicationJsonResponse<Op>>>;

type RequestBodyJson<Op> = Op extends {
  requestBody: { content: { "application/json": infer T } };
}
  ? T
  : never;

/** 成功分支（`success: true`）的 `data` 类型。 */
export type SidecarGet<P extends keyof paths> = paths[P] extends { get: infer Op }
  ? OperationData<Op>
  : never;

export type SidecarPost<P extends keyof paths> = paths[P] extends { post: infer Op }
  ? OperationData<Op>
  : never;

export type SidecarPut<P extends keyof paths> = paths[P] extends { put: infer Op }
  ? OperationData<Op>
  : never;

export type SidecarDelete<P extends keyof paths> = paths[P] extends { delete: infer Op }
  ? OperationData<Op>
  : never;

/** POST request body（`application/json`）的 JSON shape。 */
export type SidecarPostBody<P extends keyof paths> = paths[P] extends { post: infer Op }
  ? RequestBodyJson<Op>
  : never;

// ---------------------------------------------------------------------------
// Runtime envelope
// ---------------------------------------------------------------------------

type EnvelopeSuccess<T> = { success: true; data: T };
type ErrorMetadata = {
  status?: number;
  category?: string;
  detail?: unknown;
  message?: unknown;
  error?: unknown;
  code?: unknown;
  request_id?: unknown;
  requestId?: unknown;
  attempt_id?: unknown;
  attemptId?: unknown;
};
type EnvelopeError = { success: false } & ErrorMetadata;
type Envelope<T> = EnvelopeSuccess<T> | EnvelopeError;

type SidecarProxyHeader = { name: string; value: string };
type SidecarProxyResponse = { status: number; contentType: string; body: string };

export class SidecarNotReadyError extends Error {
  constructor(message = "Sidecar 未就绪") {
    super(message);
    this.name = "SidecarNotReadyError";
  }
}

export class SidecarHttpError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly category?: SidecarErrorCategory;
  readonly detail: string;
  readonly requestId?: string;
  readonly attemptId?: string;

  constructor(
    status: number,
    message: string,
    code?: string,
    metadata: {
      category?: SidecarErrorCategory;
      detail?: string;
      requestId?: string;
      attemptId?: string;
    } = {},
  ) {
    super(message);
    this.name = "SidecarHttpError";
    this.status = status;
    this.code = code;
    this.category = metadata.category;
    this.detail = metadata.detail ?? message;
    this.requestId = metadata.requestId;
    this.attemptId = metadata.attemptId;
  }
}

export type ConflictCategory =
  | "harness_stale_revision"
  | "local_cas_conflict"
  | "dab_prompt_cache_conflict"
  | "quota_or_permission_conflict"
  | "unknown_conflict";

export type SidecarErrorCategory = ConflictCategory | "upstream_http_error" | "internal_error";

const CONFLICT_CATEGORIES = new Set<ConflictCategory>([
  "harness_stale_revision",
  "local_cas_conflict",
  "dab_prompt_cache_conflict",
  "quota_or_permission_conflict",
  "unknown_conflict",
]);

const ERROR_CATEGORIES = new Set<SidecarErrorCategory>([
  ...CONFLICT_CATEGORIES,
  "upstream_http_error",
  "internal_error",
]);

function declaredErrorCategory(value: string): SidecarErrorCategory | undefined {
  return ERROR_CATEGORIES.has(value as SidecarErrorCategory)
    ? (value as SidecarErrorCategory)
    : undefined;
}

function isConflictCategory(value: SidecarErrorCategory | undefined): value is ConflictCategory {
  return Boolean(value && CONFLICT_CATEGORIES.has(value as ConflictCategory));
}

function classifyConflict(
  status: number,
  code: string,
  detail: string,
): ConflictCategory | undefined {
  if (status !== 409) return undefined;
  const text = `${code} ${detail}`.toLowerCase().replaceAll("-", "_");
  if (text.includes("harness") && (text.includes("stale") || text.includes("revision"))) {
    return "harness_stale_revision";
  }
  if (
    ["cas_conflict", "compare_and_swap", "state_conflict", "etag_conflict"].some((v) =>
      text.includes(v),
    )
  ) {
    return "local_cas_conflict";
  }
  if (
    (text.includes("prompt_cache") || text.includes("prompt cache")) &&
    ["prefix", "epoch", "conflict", "mismatch"].some((v) => text.includes(v))
  ) {
    return "dab_prompt_cache_conflict";
  }
  if (
    ["quota", "permission", "forbidden", "entitlement", "capability"].some((v) => text.includes(v))
  ) {
    return "quota_or_permission_conflict";
  }
  return "unknown_conflict";
}

function classifyErrorCategory(status: number, code: string, detail: string): SidecarErrorCategory {
  return (
    classifyConflict(status, code, detail) ??
    (status >= 400 ? "upstream_http_error" : "internal_error")
  );
}

function safeErrorText(value: unknown, fallback = "", limit = 500): string {
  if (value && typeof value === "object") {
    const nested = value as ErrorMetadata;
    value = nested.detail ?? nested.message ?? nested.error ?? nested.code;
  }
  if (!["string", "number"].includes(typeof value)) return fallback;
  return String(value)
    .replace(/\s+/g, " ")
    .replace(
      /\b(?:authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)\b\s*[:=]\s*[^\s,;]+/gi,
      "$1=[REDACTED]",
    )
    .replace(/\b[a-z]:\\[^\s"']+/gi, "[REDACTED_PATH]")
    .replace(/(?:^|\s)\/(?:[^/\s]+\/)+[^/\s"']+/g, " [REDACTED_PATH]")
    .replace(/\b[A-Za-z0-9+/]{80,}={0,2}\b/g, "[REDACTED_BASE64]")
    .slice(0, limit);
}

function safeErrorId(value: unknown): string | undefined {
  const text = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z0-9._:-]{1,128}$/.test(text) ? text : undefined;
}

/**
 * 对 sidecar `/api/v1/*` 端点做一次 JSON 调用，按信封 `{ success, data } | { success, error }` 解构：
 * 失败分支抛 `SidecarHttpError`；2xx 但内容不合信封（非 JSON、不是对象、缺 `data`）抛
 * `SidecarProtocolError`（`./sidecarProtocol`）。`path` 由调用方显式拼接（含 query string）。
 *
 *
 * 实际 HTTP transport 由 Rust Host 代发，不再从 WebView 直接 `fetch`
 * `127.0.0.1`。这样全局 VPN / 系统代理即使接管浏览器层 localhost，也不会
 * 影响这些 sidecar JSON / KB 上传请求；Rust 侧统一使用 `.no_proxy()`。
 */
export async function sidecarFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await requestViaHost(path, init);
  const contentType = resp.contentType;
  if (!contentType.includes("application/json")) {
    if (resp.status < 200 || resp.status >= 300) {
      throw new SidecarHttpError(resp.status, `Sidecar HTTP ${resp.status}`, undefined, {
        category: "upstream_http_error",
      });
    }
    return expectSidecarNoContent(resp.status, resp.body) as unknown as T;
  }
  const json = readSidecarEnvelope(resp.status, resp.body) as Envelope<T> | ErrorMetadata;
  if (resp.status < 200 || resp.status >= 300 || !("success" in json) || !json.success) {
    const outer = json as ErrorMetadata;
    const nested =
      outer.detail && typeof outer.detail === "object" ? (outer.detail as ErrorMetadata) : {};
    const detail = safeErrorText(
      nested.detail ?? nested.message ?? nested.error ?? outer.error ?? outer.detail,
      `Sidecar HTTP ${resp.status}`,
    );
    const code = safeErrorText(nested.code ?? outer.code, "", 100) || undefined;
    const declaredCategory = declaredErrorCategory(
      safeErrorText(nested.category ?? outer.category, "", 100),
    );
    const inferredCategory = classifyErrorCategory(resp.status, code ?? "", detail);
    const category =
      resp.status === 409
        ? isConflictCategory(declaredCategory)
          ? declaredCategory
          : inferredCategory
        : declaredCategory === "upstream_http_error" || declaredCategory === "internal_error"
          ? declaredCategory
          : inferredCategory;
    const error = new SidecarHttpError(resp.status, detail, code, {
      category,
      detail,
      requestId: safeErrorId(
        nested.request_id ?? nested.requestId ?? outer.request_id ?? outer.requestId,
      ),
      attemptId: safeErrorId(
        nested.attempt_id ?? nested.attemptId ?? outer.attempt_id ?? outer.attemptId,
      ),
    });
    throw notifySidecarHttpError(error);
  }
  return json.data;
}

async function requestViaHost(path: string, init?: RequestInit): Promise<SidecarProxyResponse> {
  if (init?.body instanceof FormData) {
    return uploadFormDataViaHost(path, init.body);
  }

  const method = (init?.method ?? "GET").toUpperCase();
  const body = typeof init?.body === "string" ? init.body : undefined;
  return invokeCommand<SidecarProxyResponse>(CMD.SIDECAR_JSON_REQUEST, {
    request: {
      method,
      path,
      body,
      headers: headersToProxyList(init?.headers),
    },
  });
}

async function uploadFormDataViaHost(path: string, form: FormData): Promise<SidecarProxyResponse> {
  if (path !== "/api/v1/kb/upload") {
    throw new Error(`Unsupported sidecar multipart endpoint: ${path}`);
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    throw new Error("KB upload requires a File field");
  }
  const uploadPath = String(form.get("path") ?? "/");
  const contentBase64 = await fileToBase64(file);

  return invokeCommand<SidecarProxyResponse>(CMD.SIDECAR_KB_UPLOAD, {
    request: {
      filename: file.name,
      path: uploadPath,
      contentBase64,
    },
  });
}

function headersToProxyList(headers: RequestInit["headers"]): SidecarProxyHeader[] {
  if (!headers) return [];
  return Array.from(new Headers(headers).entries()).map(([name, value]) => ({ name, value }));
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/**
 * JSON POST 便捷方法：自动 `Content-Type: application/json` + body
 * JSON 序列化；返回值仍走 `sidecarFetch` 信封判别。
 */
export async function sidecarPostJson<T>(
  path: string,
  body: unknown,
  init?: Omit<RequestInit, "body" | "method">,
): Promise<T> {
  return sidecarFetch<T>(path, {
    ...init,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    body: JSON.stringify(body ?? null),
  });
}
