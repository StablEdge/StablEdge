/**
 * 输入框外部文件（拖入、对话框选择、剪贴板里的文件路径）落成附件：先问宿主文件元信息，
 * 预览图类文件复制进对话附件目录并生成缩略图，其余直接引用原路径。从 `useChatAttachments` 移出，
 * 那边只管附件状态与 chip。
 */
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import type { AttachedFile } from "../../../components/Chat/chatInput/chipFactory";
import { isPreviewImageFile } from "../../../components/Chat/fileKindUtils";
import { copyLocalAttachment } from "./copyLocalAttachment";
import { genFileId } from "./usePastedAttachments";

async function probeFileMeta(
  filePath: string,
): Promise<{ size: number; isFile: boolean; isDirectory: boolean } | null> {
  try {
    const meta = await invokeCmd(CMD.FS_STAT, { path: filePath });
    return { size: meta.size, isFile: meta.is_file, isDirectory: !meta.is_file };
  } catch {
    return null;
  }
}

export async function stageExternalAttachment(
  filePath: string,
  threadId: string,
): Promise<AttachedFile | null> {
  const name = filePath.split(/[\\/]/).pop() || "file";
  const meta = await probeFileMeta(filePath);
  if (!meta) return null;

  // 按本地预览口径复制并生成缩略图（含 svg）；是否发成模型图片由发送时的 isImageFile 决定。
  if (meta.isFile && isPreviewImageFile(name)) {
    // 每次选择/拖入都生成独立的 tf-* 文件，后续 segment 只持久化 Host 管理目录
    // 中的不可变路径。即使用户改写或删除外部原图，旧轮也不会被同路径的新内容污染。
    const copied = await copyLocalAttachment(filePath, name, threadId);
    return {
      id: copied.id,
      name,
      size: meta.size,
      path: copied.stored_path,
      isDirectory: false,
      thumbnailUrl: copied.thumbnail_data_url || undefined,
    };
  }

  return {
    id: genFileId(),
    name,
    size: meta.size,
    path: filePath,
    isDirectory: meta.isDirectory,
  };
}
