/**
 * 枚举整段对话里参与左右切换的图片（方案 §4，纯函数）。
 *
 * - 按轮次顺序：用户附件、助手正文图片（Markdown / HTML）、图片类工具卡，产物卡的图片排在所在轮末尾；
 * - 泡泡（来信条、子代理唤醒条）里的图片不计（Q1），子代理分组不展开（Q2）；
 * - 按 `sourceKey` 去重，保留第一次出现的位置；生图结果带说明（提示词、模型）。
 */
import type { AgentFileOutput, RenderTurn } from "../../../entities/chat/renderTypes";
import type { ChatSegment } from "../../../entities/chat/types";
import { parseFileMarker } from "../../../components/Chat/chatInput/fileMarker";
import { normalizeRemoteAttachmentMarkers } from "../../../components/Chat/chatInput/remoteAttachmentMarkers";
import {
  creativeImageCaption,
  extractToolImagePaths,
} from "../../../components/Chat/chatCards/toolImages";
import { isSubagentWakeText } from "../../background-subagents/subagentWakeText";
import { readPeerMessages } from "../../peer-inbox/peerMessages";
import { isAbsolutePath } from "../../../stores/workspacePath";
import { extractContentImages, mediaKindOfPath, pathItem } from "./mediaSource";
import type { MediaItem } from "./mediaViewerTypes";

const FILE_MARKER_RE = /<file:[^>]+>/g;

export interface CollectOptions {
  /** 产物卡里的文件（按 `turnId` 归到所在轮）。 */
  fileOutputs?: readonly AgentFileOutput[];
  /** 来信轮的用户段 id（这些轮是泡泡，不计）。 */
  bubbleSegmentIds?: ReadonlySet<string>;
}

/** 来信轮：用户段 metadata 带 `peerMessages`。 */
export function peerBubbleSegmentIds(segments: readonly ChatSegment[]): Set<string> {
  const ids = new Set<string>();
  for (const segment of segments) {
    if (segment.role === "user" && readPeerMessages(segment.metadata).length > 0) {
      ids.add(segment.id);
    }
  }
  return ids;
}

/** 该用户轮是否画成泡泡（与 `MessageBubble` 的判定一致）。 */
export function isBubbleTurn(turn: RenderTurn, bubbleSegmentIds?: ReadonlySet<string>): boolean {
  if (isSubagentWakeText(turn.userText)) return true;
  return Boolean(turn.userSegmentId && bubbleSegmentIds?.has(turn.userSegmentId));
}

function userAttachmentImages(text: string): MediaItem[] {
  const out: MediaItem[] = [];
  for (const match of normalizeRemoteAttachmentMarkers(text).matchAll(FILE_MARKER_RE)) {
    const marker = parseFileMarker(match[0]);
    if (!marker || marker.isDirectory || !marker.path) continue;
    if (mediaKindOfPath(marker.name) !== "image" && mediaKindOfPath(marker.path) !== "image") {
      continue;
    }
    out.push(pathItem(marker.path, "image", marker.name));
  }
  return out;
}

function assistantImages(turn: RenderTurn): MediaItem[] {
  const out: MediaItem[] = [];
  for (const part of turn.parts) {
    if (part.type === "output") {
      out.push(...extractContentImages(part.content));
    } else if (part.type === "tool_call") {
      for (const call of part.toolCalls) {
        // 生图结果带上提示词与模型（Q-284），左右切到这张时查看器也能显示。
        const caption = creativeImageCaption(call.toolName, call.input);
        for (const path of extractToolImagePaths(call.toolName, call.input, call.output)) {
          const item = pathItem(path, "image");
          out.push(caption ? { ...item, caption } : item);
        }
      }
    }
  }
  return out;
}

function outputImage(output: AgentFileOutput): MediaItem | null {
  const path = output.stored_path;
  // 相对路径要经宿主解析才知道落在哪，枚举阶段拿不到，先不计。
  if (!path || !isAbsolutePath(path)) return null;
  if (mediaKindOfPath(output.file_name || path) !== "image") return null;
  return pathItem(path, "image", output.file_name);
}

function groupOutputsByTurn(outputs: readonly AgentFileOutput[]): {
  byTurn: Map<string, MediaItem[]>;
  orphans: MediaItem[];
} {
  const byTurn = new Map<string, MediaItem[]>();
  const orphans: MediaItem[] = [];
  for (const output of outputs) {
    const item = outputImage(output);
    if (!item) continue;
    if (!output.turnId) {
      orphans.push(item);
      continue;
    }
    const list = byTurn.get(output.turnId) ?? [];
    list.push(item);
    byTurn.set(output.turnId, list);
  }
  return { byTurn, orphans };
}

export function collectThreadImages(
  turns: readonly RenderTurn[],
  { fileOutputs = [], bubbleSegmentIds }: CollectOptions = {},
): MediaItem[] {
  const { byTurn, orphans } = groupOutputsByTurn(fileOutputs);
  // 用户轮与助手轮共用 turnId：产物排在该 turnId 最后一轮（通常是助手轮）之后。
  const lastIndexOfTurn = new Map<string, number>();
  turns.forEach((turn, index) => lastIndexOfTurn.set(turn.turnId, index));
  const ordered: MediaItem[] = [];
  turns.forEach((turn, index) => {
    if (turn.role === "user") {
      if (!isBubbleTurn(turn, bubbleSegmentIds) && turn.userText) {
        ordered.push(...userAttachmentImages(turn.userText));
      }
    } else {
      ordered.push(...assistantImages(turn));
    }
    const outputs = byTurn.get(turn.turnId);
    if (outputs && lastIndexOfTurn.get(turn.turnId) === index) {
      ordered.push(...outputs);
      byTurn.delete(turn.turnId);
    }
  });
  for (const rest of byTurn.values()) ordered.push(...rest);
  ordered.push(...orphans);
  return dedupeBySourceKey(ordered);
}

/**
 * 按 `sourceKey` 去重，保留第一次出现的位置；同一张图先以别的身份出现（如正文里引用了生图结果）、
 * 后面的生图项才带说明时，把说明补到保留的那一项上。
 */
export function dedupeBySourceKey(items: readonly MediaItem[]): MediaItem[] {
  const kept = new Map<string, number>();
  const out: MediaItem[] = [];
  for (const item of items) {
    const at = kept.get(item.sourceKey);
    if (at === undefined) {
      kept.set(item.sourceKey, out.length);
      out.push(item);
    } else if (item.caption && !out[at].caption) {
      out[at] = { ...out[at], caption: item.caption };
    }
  }
  return out;
}
