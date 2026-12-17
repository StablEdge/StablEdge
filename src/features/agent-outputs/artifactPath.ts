import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import type { ArtifactItem } from "./types";

/** 产物仓里的 storedPath → 磁盘上的真实路径（宿主校验归属）。 */
export async function resolveArtifactPath(item: ArtifactItem): Promise<string> {
  return invokeCmd(CMD.AGENT_OUTPUT_RESOLVE, {
    storedPath: item.storedPath,
    threadId: item.threadId ?? null,
  });
}
