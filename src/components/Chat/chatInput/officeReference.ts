import type { OfficeReference, OfficeReferenceLocator } from "../../../entities/chat";
import {
  CODE_REF_MAX_SNAPSHOT_CHARS,
  referenceBaseName,
  resolveReferencePath,
} from "./codeReference";

export const OFFICE_REF_MIME = "application/x-stabledge-office-reference";

const MARKER_PREFIX = "<office-ref:";
const MARKER_SUFFIX = ">";

function genOfficeReferenceId(): string {
  return `office-ref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function truncateOfficeSnapshot(text: string): { text: string; truncated: boolean } {
  if (text.length <= CODE_REF_MAX_SNAPSHOT_CHARS) return { text, truncated: false };
  return { text: text.slice(0, CODE_REF_MAX_SNAPSHOT_CHARS), truncated: true };
}

function xlsxColumnLabel(oneBasedIndex: number): string {
  let n = Math.max(1, Math.floor(oneBasedIndex));
  let label = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

function xlsxAddress(row: number, col: number): string {
  return `${xlsxColumnLabel(col)}${row}`;
}

export function formatOfficeLocator(locator: OfficeReferenceLocator): string {
  if (locator.kind === "docx") {
    return locator.startBlock === locator.endBlock
      ? `L${locator.startBlock}`
      : `L${locator.startBlock}-L${locator.endBlock}`;
  }
  if (locator.kind === "pptx") {
    return `第 ${locator.slideIndex + 1} 页`;
  }
  const sheet = locator.sheetName || `Sheet ${locator.sheetId}`;
  const start = xlsxAddress(locator.startRow, locator.startCol);
  const end = xlsxAddress(locator.endRow, locator.endCol);
  if (locator.mode === "row") return `${sheet} 第${locator.startRow}行`;
  if (locator.mode === "column") return `${sheet} ${xlsxColumnLabel(locator.startCol)}列`;
  if (locator.mode === "cell") return `${sheet} ${start}`;
  return `${sheet} ${start}:${end}`;
}

export function buildOfficeReference(input: {
  absPath: string;
  kind: OfficeReference["kind"];
  locator: OfficeReferenceLocator;
  text: string;
  workspaceRoot: string | null;
  label?: string;
}): OfficeReference {
  const { path, pathMode, workspaceRoot } = resolveReferencePath(
    input.absPath,
    input.workspaceRoot,
  );
  const { text, truncated } = truncateOfficeSnapshot(input.text);
  return {
    id: genOfficeReferenceId(),
    kind: input.kind,
    path,
    pathMode,
    ...(workspaceRoot ? { workspaceRoot } : {}),
    fileName: referenceBaseName(input.absPath),
    label: input.label ?? formatOfficeLocator(input.locator),
    locator: input.locator,
    text,
    truncated,
  };
}

export function serializeOfficeRef(ref: OfficeReference): string {
  return JSON.stringify(ref);
}

export function parseOfficeRef(raw: string): OfficeReference | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const ref = data as Partial<OfficeReference>;
  if (
    !ref.kind ||
    !["docx", "xlsx", "pptx"].includes(ref.kind) ||
    typeof ref.path !== "string" ||
    typeof ref.fileName !== "string" ||
    typeof ref.label !== "string" ||
    !ref.locator ||
    typeof ref.locator !== "object"
  ) {
    return null;
  }
  return {
    id: typeof ref.id === "string" && ref.id ? ref.id : genOfficeReferenceId(),
    kind: ref.kind,
    path: ref.path,
    pathMode: ref.pathMode === "workspace_relative" ? "workspace_relative" : "absolute",
    ...(typeof ref.workspaceRoot === "string" && ref.workspaceRoot
      ? { workspaceRoot: ref.workspaceRoot }
      : {}),
    fileName: ref.fileName,
    label: ref.label,
    locator: ref.locator as OfficeReferenceLocator,
    text: typeof ref.text === "string" ? ref.text : "",
    truncated: ref.truncated === true,
  };
}

export function serializeOfficeRefMarker(ref: OfficeReference): string {
  const marker = {
    kind: ref.kind,
    path: ref.path,
    pathMode: ref.pathMode,
    workspaceRoot: ref.workspaceRoot ?? "",
    fileName: ref.fileName,
    label: ref.label,
    locator: ref.locator,
  };
  return `${MARKER_PREFIX}${encodeURIComponent(JSON.stringify(marker))}${MARKER_SUFFIX}`;
}

export function parseOfficeRefMarker(marker: string): OfficeReference | null {
  if (!marker.startsWith(MARKER_PREFIX) || !marker.endsWith(MARKER_SUFFIX)) return null;
  const body = marker.slice(MARKER_PREFIX.length, -MARKER_SUFFIX.length);
  try {
    return parseOfficeRef(decodeURIComponent(body));
  } catch {
    return null;
  }
}
