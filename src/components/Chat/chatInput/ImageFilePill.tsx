import { useState, useEffect } from "react";
import { FileImage } from "../../../shared/ui/icons";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { coloredFileChipStyle } from "../fileChipStyles";
import { threadIdOfNode } from "../../../features/chat/composerInsert";
import { mediaDataAttrs } from "../../../features/media/menu/mediaTarget";
import { openImageLightbox } from "../imageLightboxStore";
import { CHIP_IMAGE_CLASS, CHIP_IMAGE_THUMB_CLASS } from "./chatInputClasses";
import { ChatChip } from "../../../features/chat/chips/ChatChip";

const PLACEHOLDER_ICON_SIZE = 11;

export function ImageFilePill({ fileName, filePath }: { fileName: string; filePath: string }) {
  const [thumb, setThumb] = useState<string>("");
  const chipStyle = coloredFileChipStyle(fileName);

  useEffect(() => {
    if (!filePath) return;
    invokeCmd(CMD.FS_READ_IMAGE_THUMBNAIL, { path: filePath })
      .then((r) => {
        if (r.thumbnail_data_url) setThumb(r.thumbnail_data_url);
      })
      .catch(() => {});
  }, [filePath]);

  const open = (host: HTMLElement) =>
    openImageLightbox({
      path: filePath,
      name: fileName,
      src: filePath ? undefined : thumb || undefined,
      threadId: threadIdOfNode(host),
    });

  // 与其它包裹一致：单击只选中（不触发气泡的撤回 / 编辑），双击或 Enter 打开大图查看器。
  return (
    <ChatChip
      kind="image"
      attrs={mediaDataAttrs({ kind: "image", name: fileName, path: filePath || undefined })}
      onOpen={open}
      title={fileName}
      className={`${CHIP_IMAGE_CLASS} cursor-zoom-in items-center justify-center`}
    >
      {thumb ? (
        <img src={thumb} alt={fileName} className={CHIP_IMAGE_THUMB_CLASS} draggable={false} />
      ) : (
        <FileImage
          size={PLACEHOLDER_ICON_SIZE}
          className="shrink-0"
          style={{ color: chipStyle.color }}
        />
      )}
    </ChatChip>
  );
}
