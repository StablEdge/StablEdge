/**
 * `handleInbound` 主 switch 之外的业务帧：置顶与项目整理（§6.11 / §6.12；分组帧由宿主处理）、产物列表（§6.15）、
 * 中断后继续（§6.16）、卡片限时（§6.17）、知识库与云盘下载（§6.18）。改了对话状态的经 `withFlush` 回执后立即推一次。
 */
import type { MobileAck } from "../../api/mobile";
import { ACK, fail, type Body } from "./bridgeAck";
import { handleArtifactList } from "./bridgeArtifacts";
import { PROJECT_TYPES, handleProjects } from "./bridgeProjects";
import { handleAbandon, handleResume } from "./bridgeResume";
import { handleCardTimeoutSet } from "./bridgeTimeout";
import { KB_TYPES, handleKb } from "./bridgeKb";
import { handleKbDownload } from "./bridgeKbDownload";
import { KB_WRITE_TYPES, handleKbWrite } from "./bridgeKbWrite";
import { QUEUE_TYPES, handleQueue } from "./bridgeQueue";
import { BUILD_CAPS } from "../../platform/buildFlavor";

/** 宿主只把云盘下载（object_uuid / `kd-` 开头的 download_id）转给前端。 */
const DOWNLOAD_TYPES = new Set(["file.download.begin", "file.download.chunk", "file.download.end"]);

type WithFlush = (pending: Promise<MobileAck>) => Promise<MobileAck>;

export function handleMore(
  type: string,
  body: Body,
  withFlush: WithFlush,
  deviceId: string,
): Promise<MobileAck> {
  if (PROJECT_TYPES.has(type)) return withFlush(handleProjects(type, body));
  // 云知识库与云盘下载都走 UB：没有 UB 服务的形态（StablEdge Me）一律回不支持。
  const kbFrame = KB_TYPES.has(type) || KB_WRITE_TYPES.has(type) || DOWNLOAD_TYPES.has(type);
  if (kbFrame && !BUILD_CAPS.UB_SERVICES)
    return Promise.resolve(fail(ACK.UNSUPPORTED, "unsupported"));
  if (KB_TYPES.has(type)) return handleKb(type, body);
  if (KB_WRITE_TYPES.has(type)) return handleKbWrite(type, body);
  if (DOWNLOAD_TYPES.has(type)) return handleKbDownload(deviceId, type, body);
  if (QUEUE_TYPES.has(type)) return withFlush(handleQueue(type, body));
  switch (type) {
    case "artifact.list":
      return handleArtifactList(body);
    case "conversation.resume":
      return withFlush(handleResume(body));
    case "conversation.abandon":
      return withFlush(handleAbandon(body));
    case "card_timeout.set":
      return withFlush(handleCardTimeoutSet(body));
    default:
      return Promise.resolve(fail(ACK.BAD_REQUEST, "unsupported"));
  }
}
