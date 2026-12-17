/**
 * 单条 turn 下的文件输出（轮末产物、团队对话消息共用）。
 *
 * 0.4.6 起按产物卡方案 C 渲染（`ArtifactTurnGallery`）：单张图片是大图卡，其余是带「本轮产物
 * 共 N 个」表头的横向缩略图条，超出一行横向滚动，不再折叠成「展开其余 N 个文件」。
 */
import { useMemo } from "react";
import { ArtifactTurnGallery } from "../../features/agent-outputs/ArtifactTurnGallery";
import type { ArtifactItem } from "../../features/agent-outputs/types";
import type { AgentFileOutput } from "../../stores/chatStore";

export function fileOutputToArtifactItem(file: AgentFileOutput, threadId?: string): ArtifactItem {
  return {
    id: file.id,
    fileName: file.file_name,
    storedPath: file.stored_path,
    fileSize: file.file_size,
    mimeType: file.mime_type,
    createdAt: file.created_at,
    threadId,
    turnId: file.turnId,
    title: file.title,
    description: file.description,
    source: file.source,
    primary: file.primary,
  };
}

export function FileOutputGroup({
  files,
  threadId,
}: {
  files: AgentFileOutput[];
  threadId?: string;
  /** 旧调用方仍会传；渲染已不需要按 turn 拼 key。 */
  turnId?: string;
}) {
  const items = useMemo(
    () => files.map((file) => fileOutputToArtifactItem(file, threadId)),
    [files, threadId],
  );
  if (items.length === 0) return null;
  return (
    <div className="my-4">
      <ArtifactTurnGallery items={items} />
    </div>
  );
}
