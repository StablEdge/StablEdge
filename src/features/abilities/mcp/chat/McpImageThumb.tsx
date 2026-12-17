/**
 * MCP 工具结果附上的图片：复用工具图片网格（缩略图经 `src/platform` 的
 * `fs_read_image_thumbnail` 读取，点开走统一灯箱放大），上方标明来源服务器、内容不可信。
 */
import { useTranslation } from "react-i18next";
import { ToolImageGrid } from "../../../../components/Chat/chatCards/ToolImageGrid";

export type McpImageThumbProps = {
  server: string;
  paths: string[];
};

export function McpImageThumb({ server, paths }: McpImageThumbProps) {
  const { t } = useTranslation("chat");
  if (paths.length === 0) return null;
  return (
    <div data-testid="mcp-image-thumbs" className="flex flex-col gap-1 px-3 pb-1">
      <span className="text-caption text-fg-subtle">{t("mcp.image.untrusted", { server })}</span>
      <ToolImageGrid paths={paths} />
    </div>
  );
}
