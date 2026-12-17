/**
 * 登记给用户的图片：复用工具图片网格（宿主缩略图、点开灯箱、右键媒体菜单都和工具图片一样），
 * 不套卡片框；单张 / 多张的尺寸规则由网格统一处理，与图片工具卡一致。
 */
import { ToolImageGrid } from "../../../components/Chat/chatCards/ToolImageGrid";

export type ArtifactImageBlockProps = {
  paths: string[];
};

export function ArtifactImageBlock({ paths }: ArtifactImageBlockProps) {
  if (paths.length === 0) return null;
  return (
    <div data-testid="artifact-image-block">
      <ToolImageGrid paths={paths} />
    </div>
  );
}
