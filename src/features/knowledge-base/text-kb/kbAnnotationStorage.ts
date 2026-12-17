/**
 * 文本知识库文档的个人备注：复用编辑器标注模块的格式，但只存本机，
 * 不写进云端正文（否则会进入检索索引、被 Agent 读到、被其他成员看到）。
 */
import {
  joinAnnotations,
  splitAnnotations,
  type MarkdownAnnotation,
} from "../../editor/markdown-annotations/annotationFormat";
import { scopedLocalStorage } from "../../../platform/scopedStorage";
import { STORAGE_KEY } from "../../../platform/storage";
import { KB_ANNOTATION_MAX_DOCUMENTS } from "./constants";

interface AnnotationEntry {
  block: string;
  updatedAt: number;
}

type AnnotationMap = Record<string, AnnotationEntry>;

function isEntry(value: unknown): value is AnnotationEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.block === "string" && typeof entry.updatedAt === "number";
}

function readAll(): AnnotationMap {
  try {
    const raw = scopedLocalStorage.getItem(STORAGE_KEY.SE_KB_DOC_ANNOTATIONS_V1);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const result: AnnotationMap = {};
    for (const [key, value] of Object.entries(parsed)) if (isEntry(value)) result[key] = value;
    return result;
  } catch {
    return {};
  }
}

function writeAll(map: AnnotationMap): void {
  try {
    if (Object.keys(map).length === 0) {
      scopedLocalStorage.removeItem(STORAGE_KEY.SE_KB_DOC_ANNOTATIONS_V1);
      return;
    }
    scopedLocalStorage.setItem(STORAGE_KEY.SE_KB_DOC_ANNOTATIONS_V1, JSON.stringify(map));
  } catch {
    // 配额满或存储不可用：备注只是失去持久化，不影响阅读。
  }
}

export function readKbAnnotations(objectUuid: string): MarkdownAnnotation[] {
  const entry = readAll()[objectUuid];
  return entry ? splitAnnotations(entry.block).annotations : [];
}

export function writeKbAnnotations(
  objectUuid: string,
  annotations: readonly MarkdownAnnotation[],
  now = Date.now(),
): void {
  const map = readAll();
  if (annotations.length === 0) {
    if (!(objectUuid in map)) return;
    delete map[objectUuid];
    writeAll(map);
    return;
  }
  map[objectUuid] = { block: joinAnnotations("", annotations), updatedAt: now };
  const keys = Object.keys(map);
  if (keys.length > KB_ANNOTATION_MAX_DOCUMENTS) {
    keys
      .sort((a, b) => map[a].updatedAt - map[b].updatedAt)
      .slice(0, keys.length - KB_ANNOTATION_MAX_DOCUMENTS)
      .forEach((stale) => delete map[stale]);
  }
  writeAll(map);
}
