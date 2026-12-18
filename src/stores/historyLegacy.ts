import type { ChatSegment, ImageAttachment, LegacyMessage } from "../entities/chat/types";
import { sortSegments, createSegment } from "./renderTurns";
import { dedupeToolSegments } from "./dedupeToolSegments";

export function legacyMessagesToSegments(
  threadId: string,
  messages: LegacyMessage[],
): ChatSegment[] {
  const result: ChatSegment[] = [];
  let seqNo = 1;

  for (const message of [...messages].sort((a, b) => a.timestamp - b.timestamp)) {
    const turnId = `legacy-${message.id}`;

    if (message.role === "user") {
      result.push({
        ...createSegment(threadId, turnId, seqNo++, "user", "user", message.content),
        createdAt: message.timestamp,
      });
      continue;
    }

    if (message.thinkingContent) {
      result.push({
        ...createSegment(
          threadId,
          turnId,
          seqNo++,
          "assistant",
          "thinking",
          message.thinkingContent,
        ),
        createdAt: message.timestamp,
      });
    }

    if (message.toolCalls?.length) {
      message.toolCalls.forEach((call, index) => {
        const toolCallId = `${message.id}:tool:${index}`;
        result.push({
          ...createSegment(threadId, turnId, seqNo++, "assistant", "tool_call", call.input, {
            toolCallId,
            toolName: call.tool,
          }),
          createdAt: message.timestamp,
        });
        if (call.output) {
          result.push({
            ...createSegment(threadId, turnId, seqNo++, "assistant", "tool_result", call.output, {
              toolCallId,
              toolName: call.tool,
            }),
            createdAt: message.timestamp,
          });
        }
      });
    }

    if (message.content) {
      result.push({
        ...createSegment(
          threadId,
          turnId,
          seqNo++,
          "assistant",
          "assistant_final",
          message.content,
        ),
        createdAt: message.timestamp,
      });
    }
  }

  return result;
}

export function normalizeLoadedSegments(
  threadId: string,
  raw: string,
): { segments: ChatSegment[]; migrated: boolean } {
  return normalizeParsedSegments(threadId, JSON.parse(raw || "[]"));
}

/** 同 `normalizeLoadedSegments`，入参是已解析的库内容；原样保留的段与解析出的对象是同一引用。 */
export function normalizeParsedSegments(
  threadId: string,
  parsed: unknown,
  onRewrite?: (segment: ChatSegment) => void,
): { segments: ChatSegment[]; migrated: boolean } {
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return { segments: [], migrated: false };
  }

  const looksLikeSegments = parsed.every((item: unknown) => {
    if (!item || typeof item !== "object") return false;
    const candidate = item as Record<string, unknown>;
    return (
      typeof candidate.threadId === "string" &&
      typeof candidate.turnId === "string" &&
      typeof candidate.seqNo === "number" &&
      typeof candidate.segType === "string"
    );
  });

  if (looksLikeSegments) {
    const segments = (parsed as ChatSegment[]).map((segment) => {
      if (segment.role !== "user" || segment.segType !== "user") return segment;
      const imageAttachments = getSegmentImageAttachments(segment);
      if (imageAttachments.length === 0) return segment;
      const rewritten = {
        ...segment,
        metadata: { ...(segment.metadata || {}), imageAttachments },
      };
      onRewrite?.(rewritten);
      return rewritten;
    });
    // 老子线程里可能存了两份同一工具段（见 dedupeToolSegments），读出时去重，不迁移库。
    return { segments: dedupeToolSegments(sortSegments(segments)), migrated: false };
  }

  return {
    segments: legacyMessagesToSegments(threadId, parsed as LegacyMessage[]),
    migrated: true,
  };
}

export function normalizeImageAttachments(value: unknown): ImageAttachment[] {
  if (!Array.isArray(value)) return [];
  const normalized: ImageAttachment[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Record<string, unknown>;
    const path = typeof candidate.path === "string" ? candidate.path.trim() : "";
    if (!path) continue;
    const name =
      typeof candidate.name === "string" && candidate.name.trim()
        ? candidate.name.trim()
        : path.split(/[\\/]/).pop() || path;
    const rawMime =
      typeof candidate.mime_type === "string"
        ? candidate.mime_type
        : typeof candidate.mimeType === "string"
          ? candidate.mimeType
          : "";
    const mime_type = rawMime.trim().toLowerCase() || "image/png";
    normalized.push({ path, name, mime_type });
  }
  return normalized;
}

export function getSegmentImageAttachments(segment: ChatSegment): ImageAttachment[] {
  const metadata = segment.metadata;
  return normalizeImageAttachments(metadata?.imageAttachments ?? metadata?.image_attachments);
}
