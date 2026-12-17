import type { CSSProperties } from "react";
import { logger } from "../../../platform/log";
import { FileIcon } from "../../../components/fileIcons/FileIcon";
import { ChatChip } from "../../chat/chips/ChatChip";
import { openWith } from "../../open-with/openWith";
import { mediaDataAttrs } from "../menu/mediaTarget";

const FILE_ICON_SIZE = 13;

export interface VideoFileChipProps {
  fileName: string;
  filePath: string;
  className: string;
  labelClassName: string;
  style: CSSProperties;
}

/**
 * 用户消息里网页可播的视频附件：单击只选中，双击或 Enter 按「打开方式」设置打开
 * （默认进媒体查看器，Q5），右键走媒体菜单。点击不会触发气泡的撤回 / 编辑。
 */
export function VideoFileChip({
  fileName,
  filePath,
  className,
  labelClassName,
  style,
}: VideoFileChipProps) {
  const open = () =>
    void openWith({ path: filePath, source: "mediaViewer" }).catch((error: unknown) =>
      logger.warn("[media] 打开视频失败", filePath, error),
    );
  return (
    <ChatChip
      kind="video"
      title={filePath}
      attrs={mediaDataAttrs({ kind: "video", name: fileName, path: filePath })}
      onOpen={open}
      className={`${className} cursor-pointer`}
      style={style}
    >
      <FileIcon fileName={fileName} size={FILE_ICON_SIZE} />
      <span className={labelClassName}>{fileName}</span>
    </ChatChip>
  );
}
