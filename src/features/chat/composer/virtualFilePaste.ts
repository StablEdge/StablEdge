/**
 * `chat_attachment_paste_virtual_files`（0010）的过渡封装：微信、Outlook 等复制的虚拟文件
 * （`FileGroupDescriptorW` + `FileContents`）没有 CF_HDROP 路径，由宿主读出内容存进 `{thread_id}/in/`。
 *
 * `src/generated/commands.ts` 要等维护者跑 `codegen:commands` 才有这条命令的类型；在那之前结果按
 * `unknown` 收下、用守卫缩窄。codegen 之后改成 `invokeCmd(CMD.CHAT_ATTACHMENT_PASTE_VIRTUAL_FILES, …)`。
 */
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCommand } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import type { AttachedFile } from "../../../components/Chat/chatInput";

/** `needsNotice`：有文件没能粘进来，需要提示用户改用拖入。 */
export interface VirtualPasteOutcome {
  found: boolean;
  files: AttachedFile[];
  needsNotice: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** 与 Rust `VirtualPastedFile` 一致；形状不对的条目丢弃（调用方据此提示）。 */
function toAttachedFile(raw: unknown): AttachedFile | null {
  const record = asRecord(raw);
  const id = nonEmptyString(record?.id);
  const name = nonEmptyString(record?.name);
  const path = nonEmptyString(record?.stored_path);
  const size = record?.size;
  if (!id || !name || !path || typeof size !== "number" || !Number.isFinite(size) || size < 0) {
    return null;
  }
  return {
    id,
    name,
    size,
    path,
    isDirectory: false,
    thumbnailUrl: nonEmptyString(record?.thumbnail_data_url) ?? undefined,
  };
}

/**
 * 守卫宿主返回的 `VirtualPasteResult`。`expectFiles`：WebView 已看到剪贴板里有文件，
 * 宿主却没找到虚拟文件时也要提示，不能静默丢弃。
 */
export function toVirtualPasteOutcome(raw: unknown, expectFiles: boolean): VirtualPasteOutcome {
  const record = asRecord(raw);
  if (record?.found !== true) return { found: false, files: [], needsNotice: expectFiles };
  const rawFiles = Array.isArray(record.files) ? record.files : [];
  const files = rawFiles.map(toAttachedFile).filter((f): f is AttachedFile => f !== null);
  const skipped = Array.isArray(record.skipped) ? record.skipped.length : 0;
  const needsNotice = skipped > 0 || files.length === 0 || files.length !== rawFiles.length;
  return { found: true, files, needsNotice };
}

/** 让宿主读剪贴板里的虚拟文件；失败只记阶段，不记异常正文（可能带路径）。 */
export async function readVirtualClipboardFiles(
  threadId: string,
  expectFiles: boolean,
): Promise<VirtualPasteOutcome> {
  try {
    const raw = await invokeCommand<unknown>(CMD.CHAT_ATTACHMENT_PASTE_VIRTUAL_FILES, {
      threadId,
      scopeToken: requireAccountScopeToken(),
    });
    return toVirtualPasteOutcome(raw, expectFiles);
  } catch {
    logger.warn("Failed to read virtual clipboard files");
    return { found: false, files: [], needsNotice: expectFiles };
  }
}
