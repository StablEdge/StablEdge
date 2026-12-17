import { File, FileCode, FileImage, FileText, Puzzle } from "../../shared/ui/icons";
import excelIcon from "../../assets/office-icons/excel.svg";
import htmlIcon from "../../assets/office-icons/html.svg";
import markdownIcon from "../../assets/office-icons/markdown.svg";
import powerpointIcon from "../../assets/office-icons/powerpoint.svg";
import wordIcon from "../../assets/office-icons/word.svg";
import { isPluginPackage, fileExtension } from "./artifactRows";
import {
  ARTIFACT_CODE_EXTENSIONS,
  ARTIFACT_ICON_SIZE,
  ARTIFACT_IMAGE_EXTENSIONS,
} from "./constants";

function officeIconSource(ext: string): string | null {
  switch (ext) {
    case "doc":
    case "docx":
    case "txt":
      return wordIcon;
    case "xlsx":
    case "xls":
    case "csv":
      return excelIcon;
    case "ppt":
    case "pptx":
      return powerpointIcon;
    case "md":
      return markdownIcon;
    case "html":
    case "htm":
      return htmlIcon;
    default:
      return null;
  }
}

/** 按扩展名选的文件图标：聊天里的产物卡与产物窗口的行共用，保证同一种文件处处一个样。 */
export function ArtifactFileIcon({
  fileName,
  size = ARTIFACT_ICON_SIZE,
}: {
  fileName: string;
  size?: number;
}) {
  // 插件包图标要和能力页的插件域对齐（同一把拼图）。
  if (isPluginPackage(fileName)) return <Puzzle size={size} className="shrink-0 text-brand-500" />;

  const ext = fileExtension(fileName);
  const officeIcon = officeIconSource(ext);
  if (officeIcon) {
    return (
      <img
        src={officeIcon}
        alt=""
        width={size}
        height={size}
        className="shrink-0 drop-shadow-sm"
        draggable={false}
      />
    );
  }
  if (ext === "pdf") return <FileText size={size} className="shrink-0 text-danger" />;
  if (ARTIFACT_IMAGE_EXTENSIONS.has(ext)) {
    return <FileImage size={size} className="shrink-0 text-info" />;
  }
  if (ARTIFACT_CODE_EXTENSIONS.has(ext)) {
    return <FileCode size={size} className="shrink-0 text-brand" />;
  }
  return <File size={size} className="shrink-0 text-fg-subtle" />;
}
