/**
 * 登记图片与本轮已出过的图去重（纯函数，渲染前由 `AssistantTurnBody` 调用）。
 *
 * 常见情形：生图后再把同一张图登记为产出物、截图后登记截图。生图和截图本来就留在折叠外
 * 出图（见 `foldPlan.isDeliverableCall`），登记那一处不再重复显示。
 */
import type { RenderTurn } from "../../../entities/chat/types";
import { ARTIFACT_IMAGE_PART_TYPE } from "../../../entities/chat/artifactImagePart";
import { extractToolImagePaths } from "../../../components/Chat/chatCards/toolImages";
import { isDeliverableCall } from "../turn-fold/foldPlan";
import { WINDOWS_VERBATIM_PATH_PREFIX } from "./constants";

type TurnPart = RenderTurn["parts"][number];

const BACKSLASH = /\\/g;
const POSIX_SEPARATOR = "/";

/**
 * 判断是否同一张图用的键：去掉扩展长度前缀、统一分隔符、忽略大小写
 * （domode 只做 Windows，文件系统不区分大小写）。
 */
export function imagePathKey(path: string): string {
  const trimmed = path.trim();
  const bare = trimmed.startsWith(WINDOWS_VERBATIM_PATH_PREFIX)
    ? trimmed.slice(WINDOWS_VERBATIM_PATH_PREFIX.length)
    : trimmed;
  return bare.replace(BACKSLASH, POSIX_SEPARATOR).toLowerCase();
}

/** 本轮生图、截图结果里已经在折叠外出过的图片。 */
function deliveredImageKeys(parts: readonly TurnPart[]): Set<string> {
  const keys = new Set<string>();
  for (const part of parts) {
    if (part.type !== "tool_call") continue;
    for (const call of part.toolCalls) {
      if (!isDeliverableCall(call)) continue;
      for (const path of extractToolImagePaths(call.toolName, call.input, call.output)) {
        keys.add(imagePathKey(path));
      }
    }
  }
  return keys;
}

/**
 * 去掉重复的登记图片：生图 / 截图已出过的不再显示，同一路径登记多次只在第一次出图；
 * 一张不剩的 part 整个去掉，免得空 part 把执行过程折叠切成两段。没有变化时返回原数组。
 */
export function dedupeArtifactImageParts(parts: TurnPart[]): TurnPart[] {
  if (!parts.some((part) => part.type === ARTIFACT_IMAGE_PART_TYPE)) return parts;
  const seen = deliveredImageKeys(parts);
  let changed = false;
  const next: TurnPart[] = [];
  for (const part of parts) {
    if (part.type !== ARTIFACT_IMAGE_PART_TYPE) {
      next.push(part);
      continue;
    }
    const paths = part.paths.filter((path) => {
      const key = imagePathKey(path);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (paths.length === part.paths.length) {
      next.push(part);
      continue;
    }
    changed = true;
    if (paths.length > 0) next.push({ ...part, paths });
  }
  return changed ? next : parts;
}

/** 整轮版：没有重复时原样返回同一个对象，下游 memo 不失效。 */
export function dedupeArtifactImageTurn(turn: RenderTurn): RenderTurn {
  const parts = dedupeArtifactImageParts(turn.parts);
  return parts === turn.parts ? turn : { ...turn, parts };
}
