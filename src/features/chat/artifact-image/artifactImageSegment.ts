/**
 * 隐藏的 `artifact_report` 结果段 → 「登记给用户的图片」part（纯函数，`buildRenderTurns` 调用）。
 *
 * 只依赖段落本身和扩展名判断，不碰界面模块：store 层的渲染投影直接引用它。
 */
import type { ChatSegment, RenderTurn } from "../../../entities/chat/types";
import { ARTIFACT_IMAGE_PART_TYPE } from "../../../entities/chat/artifactImagePart";
import { extractOutputImagePaths } from "../tool-output/outputImagePaths";
import { TOOL_NAME_ARTIFACT_REPORT } from "./constants";

export type ArtifactImagePart = Extract<
  RenderTurn["parts"][number],
  { type: typeof ARTIFACT_IMAGE_PART_TYPE }
>;

/**
 * 登记成功的结果段里有图片时，生成在该段位置就地出图的 part；否则返回 null。
 *
 * 取结果段而不取调用段：入参里的路径可能是相对路径，结果文本
 * （`产出物已登记: …\n路径: <宿主解析后的路径>`）里才是能直接读取的路径，而且只在登记成功时才有；
 * 登记失败的 `Error: …` 回执没有 `路径:` 行，自然不出图。登记的不是图片时同样返回 null，
 * 非图片产出物照旧只进产物栏。
 */
export function artifactImagePart(segment: ChatSegment): ArtifactImagePart | null {
  if (segment.segType !== "tool_result" || segment.toolName !== TOOL_NAME_ARTIFACT_REPORT) {
    return null;
  }
  const paths = extractOutputImagePaths(segment.content);
  if (paths.length === 0) return null;
  return {
    type: ARTIFACT_IMAGE_PART_TYPE,
    seqNo: segment.seqNo,
    toolCallId: segment.toolCallId ?? "",
    paths,
  };
}

/** 隐藏段里要渲染出来的只有这一种；渲染投影的复用判断也据此把它算进分组。 */
export function isArtifactImageSegment(segment: ChatSegment): boolean {
  return artifactImagePart(segment) !== null;
}
