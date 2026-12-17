/**
 * 编辑器选区结构化引用的共享纯逻辑：剪贴板 MIME、路径语义换算、内容快照
 * 截断、引用 marker 编解码。
 *
 * 本模块**不依赖** React / monaco / store，是编辑器（生产引用、写剪贴板）与
 * 聊天输入框（消费剪贴板、序列化 marker、回跳）双方的单一真源；放在
 * `chatInput/` 下是因为 chip / marker / 序列化都归属输入框域，编辑器只作为
 * 引用的生产者引用本模块（单向依赖，无环）。
 */
import type { CodeReference, CodeReferencePathMode } from "../../../entities/chat";

/** 自定义剪贴板 MIME：编辑器复制时附带结构化引用，纯文本仍写 `text/plain`。 */
export const CODE_REF_MIME = "application/x-stabledge-code-reference";

/** 选区内容快照上限（字符）；超出按此截断，chip / 上下文标记「已截断」。 */
export const CODE_REF_MAX_SNAPSHOT_CHARS = 8000;

/** 路径语义取值（与 `CodeReferencePathMode` 同源，避免内联字面量）。 */
export const CODE_REF_PATH_MODE = {
  ABSOLUTE: "absolute",
  WORKSPACE_RELATIVE: "workspace_relative",
} as const satisfies Record<string, CodeReferencePathMode>;

/** 序列化进消息文本的引用 marker 包裹符；新格式正文为 JSON 数组。 */
const MARKER_PREFIX = "<ref:";
const MARKER_SUFFIX = ">";
/** 旧格式（pipe 分隔）的字段分隔符，仅解析兼容历史消息，新序列化不再产出。 */
const MARKER_SEP_LEGACY = "|";
/** marker 数组字段数（fileName, pathMode, path, workspaceRoot, startLine, endLine）。 */
const MARKER_FIELD_COUNT = 6;

/** 取路径最后一段作为文件名（兼容 Windows `\` 与 POSIX `/`）。 */
export function referenceBaseName(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

function genReferenceId(): string {
  return `ref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 统一成正斜杠并去掉尾部斜杠，便于前缀比较与相对化。 */
function normalizeForCompare(p: string): string {
  return p.replace(/[\\/]+/g, "/").replace(/\/+$/, "");
}

/**
 * 计算引用路径语义：文件位于工作区根下→相对路径（`workspace_relative`）；
 * 否则→绝对路径（`absolute`）。比较与相对化都基于正斜杠归一化结果。
 */
export function resolveReferencePath(
  absPath: string,
  workspaceRoot: string | null,
): { path: string; pathMode: CodeReferencePathMode; workspaceRoot?: string } {
  if (workspaceRoot) {
    const root = normalizeForCompare(workspaceRoot);
    const abs = normalizeForCompare(absPath);
    if (abs === root || abs.startsWith(`${root}/`)) {
      const rel = abs.slice(root.length).replace(/^\/+/, "");
      return {
        path: rel || referenceBaseName(absPath),
        pathMode: CODE_REF_PATH_MODE.WORKSPACE_RELATIVE,
        workspaceRoot,
      };
    }
  }
  return { path: absPath, pathMode: CODE_REF_PATH_MODE.ABSOLUTE };
}

/** 把引用还原为可打开的绝对路径（回跳用）。 */
export function resolveAbsolutePath(ref: CodeReference): string {
  if (ref.pathMode === CODE_REF_PATH_MODE.WORKSPACE_RELATIVE && ref.workspaceRoot) {
    const sep = ref.workspaceRoot.includes("\\") ? "\\" : "/";
    const root = ref.workspaceRoot.replace(/[\\/]+$/, "");
    const rel = ref.path.replace(/^[\\/]+/, "");
    return `${root}${sep}${rel.split("/").join(sep)}`;
  }
  return ref.path;
}

/** 按上限截断快照，返回是否被截断。 */
export function truncateSnapshot(text: string): { text: string; truncated: boolean } {
  if (text.length <= CODE_REF_MAX_SNAPSHOT_CHARS) return { text, truncated: false };
  return { text: text.slice(0, CODE_REF_MAX_SNAPSHOT_CHARS), truncated: true };
}

/** 行范围标识：单行 `L12`，多行 `L12-L28`。 */
export function formatLineRange(startLine: number, endLine: number): string {
  return startLine === endLine ? `L${startLine}` : `L${startLine}-L${endLine}`;
}

interface BuildCodeReferenceInput {
  absPath: string;
  startLine: number;
  endLine: number;
  text: string;
  languageId?: string;
  workspaceRoot: string | null;
}

/** 从编辑器选区参数构造完整引用（含路径语义、id、快照截断）。 */
export function buildCodeReference(input: BuildCodeReferenceInput): CodeReference {
  const { path, pathMode, workspaceRoot } = resolveReferencePath(
    input.absPath,
    input.workspaceRoot,
  );
  const { text, truncated } = truncateSnapshot(input.text);
  return {
    id: genReferenceId(),
    path,
    pathMode,
    ...(workspaceRoot ? { workspaceRoot } : {}),
    fileName: referenceBaseName(input.absPath),
    startLine: input.startLine,
    endLine: input.endLine,
    text,
    ...(input.languageId ? { languageId: input.languageId } : {}),
    truncated,
  };
}

/** 引用 → 剪贴板 JSON。 */
export function serializeCodeRef(ref: CodeReference): string {
  return JSON.stringify(ref);
}

function isFiniteInt(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** 剪贴板 JSON → 引用；结构不合法返回 null。 */
export function parseCodeRef(raw: string): CodeReference | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const r = data as Record<string, unknown>;
  if (
    typeof r.path !== "string" ||
    typeof r.fileName !== "string" ||
    !isFiniteInt(r.startLine) ||
    !isFiniteInt(r.endLine)
  ) {
    return null;
  }
  const pathMode =
    r.pathMode === CODE_REF_PATH_MODE.WORKSPACE_RELATIVE
      ? CODE_REF_PATH_MODE.WORKSPACE_RELATIVE
      : CODE_REF_PATH_MODE.ABSOLUTE;
  return {
    id: typeof r.id === "string" && r.id ? r.id : genReferenceId(),
    path: r.path,
    pathMode,
    ...(typeof r.workspaceRoot === "string" && r.workspaceRoot
      ? { workspaceRoot: r.workspaceRoot }
      : {}),
    fileName: r.fileName,
    startLine: r.startLine,
    endLine: r.endLine,
    text: typeof r.text === "string" ? r.text : "",
    ...(typeof r.languageId === "string" && r.languageId ? { languageId: r.languageId } : {}),
    truncated: r.truncated === true,
  };
}

/**
 * 引用 → 消息文本内联 marker（与 `<file:...>` 同族，便于在气泡里还原 pill）。
 *
 * 正文为 JSON 数组 `[fileName, pathMode, path, workspaceRoot, startLine, endLine]`：
 * JSON 自带转义，Windows 反斜杠 / 路径里的特殊字符都不会破坏分隔，且数组形态比
 * 对象更紧凑——这正是用户要求的"直接数组、不要对象"。
 */
export function serializeCodeRefMarker(ref: CodeReference): string {
  const fields = [
    ref.fileName,
    ref.pathMode,
    ref.path,
    ref.workspaceRoot ?? "",
    ref.startLine,
    ref.endLine,
  ];
  return MARKER_PREFIX + JSON.stringify(fields) + MARKER_SUFFIX;
}

export interface ParsedCodeRefMarker {
  fileName: string;
  pathMode: CodeReferencePathMode;
  path: string;
  workspaceRoot: string;
  startLine: number;
  endLine: number;
}

/** 把 marker 正文解析为 6 段字符串字段（新数组格式优先，旧 pipe 格式兜底）。 */
function markerFields(body: string): string[] | null {
  if (body.startsWith("[")) {
    try {
      const arr: unknown = JSON.parse(body);
      if (!Array.isArray(arr) || arr.length !== MARKER_FIELD_COUNT) return null;
      return arr.map((v) => (v == null ? "" : String(v)));
    } catch {
      return null;
    }
  }
  const parts = body.split(MARKER_SEP_LEGACY);
  return parts.length === MARKER_FIELD_COUNT ? parts : null;
}

/**
 * 消息文本 marker → 字段；用于气泡渲染与回跳，不含快照正文。
 * 同时支持新数组格式 `<ref:["a","mode","p","root",1,2]>` 与旧 pipe 格式
 * `<ref:a|mode|p|root|1|2>`（历史消息不坏）。
 */
export function parseCodeRefMarker(marker: string): ParsedCodeRefMarker | null {
  if (!marker.startsWith(MARKER_PREFIX) || !marker.endsWith(MARKER_SUFFIX)) return null;
  const body = marker.slice(MARKER_PREFIX.length, -MARKER_SUFFIX.length);
  const fields = markerFields(body);
  if (!fields) return null;
  const [fileName, pathModeRaw, path, workspaceRoot, startRaw, endRaw] = fields;
  const startLine = Number.parseInt(startRaw, 10);
  const endLine = Number.parseInt(endRaw, 10);
  if (!Number.isFinite(startLine) || !Number.isFinite(endLine)) return null;
  const pathMode =
    pathModeRaw === CODE_REF_PATH_MODE.WORKSPACE_RELATIVE
      ? CODE_REF_PATH_MODE.WORKSPACE_RELATIVE
      : CODE_REF_PATH_MODE.ABSOLUTE;
  return { fileName, pathMode, path, workspaceRoot, startLine, endLine };
}

/** 由 marker 字段还原一个最小可用的 `CodeReference`（无快照正文，供编辑态重建 chip）。 */
export function codeReferenceFromMarker(m: ParsedCodeRefMarker): CodeReference {
  return {
    id: genReferenceId(),
    path: m.path,
    pathMode: m.pathMode,
    ...(m.workspaceRoot ? { workspaceRoot: m.workspaceRoot } : {}),
    fileName: m.fileName,
    startLine: m.startLine,
    endLine: m.endLine,
    text: "",
    truncated: false,
  };
}

/** 由 marker 字段还原可打开的绝对路径（气泡回跳用）。 */
export function absolutePathFromMarker(m: ParsedCodeRefMarker): string {
  return resolveAbsolutePath({
    id: "",
    path: m.path,
    pathMode: m.pathMode,
    workspaceRoot: m.workspaceRoot || undefined,
    fileName: m.fileName,
    startLine: m.startLine,
    endLine: m.endLine,
    text: "",
    truncated: false,
  });
}
