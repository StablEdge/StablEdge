/**
 * 解析 sidecar `knowledge_approval.prepare_knowledge_approval` 的确认卡载荷。
 * 字段与 `python/app/knowledge/writing.py::preview_write` 一致；不是知识库写入时返回 null。
 * 云盘写动作（drive_*）的载荷见 `driveApprovalPayload.ts`。
 */

import { parseDriveApproval, type DriveApprovalPayload } from "./driveApprovalPayload";

export const KNOWLEDGE_TOOL_NAME = "knowledge";
export const KNOWLEDGE_ACTION_UPDATE = "update";
export const KNOWLEDGE_ACTION_RENAME = "rename";

export interface KnowledgeDiffHunk {
  before: string;
  after: string;
  beforeTruncated: boolean;
  afterTruncated: boolean;
}

export interface KnowledgeUpdateApproval {
  action: typeof KNOWLEDGE_ACTION_UPDATE;
  name: string;
  beforeChars: number;
  afterChars: number;
  hunks: KnowledgeDiffHunk[];
  omittedHunks: number;
}

export interface KnowledgeRenameApproval {
  action: typeof KNOWLEDGE_ACTION_RENAME;
  oldName: string;
  newName: string;
}

export type KnowledgeApprovalPayload =
  | KnowledgeUpdateApproval
  | KnowledgeRenameApproval
  | DriveApprovalPayload;

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function parseHunk(value: unknown): KnowledgeDiffHunk | null {
  if (!value || typeof value !== "object") return null;
  const hunk = value as Record<string, unknown>;
  return {
    before: str(hunk.before),
    after: str(hunk.after),
    beforeTruncated: hunk.before_truncated === true,
    afterTruncated: hunk.after_truncated === true,
  };
}

/** 卡头与提醒条上的对象：文档 / 文件名（改名写新名，上传写文件名）。 */
export function knowledgeApprovalSubject(payload: KnowledgeApprovalPayload): string {
  if ("name" in payload) return payload.name;
  if ("fileName" in payload) return payload.fileName;
  return payload.newName;
}

/** 是不是云盘写动作（drive_*）；卡头标题据此写「修改云盘」而不是「修改知识库」。 */
export function isDriveApproval(payload: KnowledgeApprovalPayload): boolean {
  return payload.action !== KNOWLEDGE_ACTION_UPDATE && payload.action !== KNOWLEDGE_ACTION_RENAME;
}

export function parseKnowledgeApproval(
  toolName: string,
  input: Record<string, unknown>,
): KnowledgeApprovalPayload | null {
  if (toolName !== KNOWLEDGE_TOOL_NAME) return null;
  const drive = parseDriveApproval(input);
  if (drive) return drive;
  if (input.action === KNOWLEDGE_ACTION_RENAME && typeof input.new_name === "string") {
    return {
      action: KNOWLEDGE_ACTION_RENAME,
      oldName: str(input.old_name),
      newName: input.new_name,
    };
  }
  if (input.action !== KNOWLEDGE_ACTION_UPDATE || !Array.isArray(input.hunks)) return null;
  return {
    action: KNOWLEDGE_ACTION_UPDATE,
    name: str(input.name),
    beforeChars: count(input.before_chars),
    afterChars: count(input.after_chars),
    hunks: input.hunks.map(parseHunk).filter((hunk): hunk is KnowledgeDiffHunk => hunk !== null),
    omittedHunks: count(input.omitted_hunks),
  };
}
