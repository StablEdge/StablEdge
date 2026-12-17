import { useState } from "react";
import { STREAMING_FADE_MS } from "./constants";
import { useStreamingReveal } from "./useStreamingReveal";

const PREVIEW_TAIL_CHARS = 600;
const PREVIEW_MASK_MIN_CHARS = 160;
const FADE_STYLE = { animationDuration: `${STREAMING_FADE_MS}ms` };

interface FadeChunk {
  start: number;
  text: string;
}

function stripMarks(text: string): string {
  return text.replace(/\*\*|`+|^#{1,6}\s+/gm, "");
}

/** 每次新放出的文字记为一段，按起始偏移做 key，已淡完的段不会重播动画。 */
function useFadeChunks(text: string): FadeChunk[] {
  const [state, setState] = useState<{ text: string; chunks: FadeChunk[] }>({
    text: "",
    chunks: [],
  });
  if (state.text === text) return state.chunks;
  const chunks = text.startsWith(state.text)
    ? [...state.chunks, { start: state.text.length, text: text.slice(state.text.length) }]
    : [{ start: 0, text }];
  const windowStart = Math.max(0, text.length - PREVIEW_TAIL_CHARS);
  const kept = chunks.filter((chunk) => chunk.start + chunk.text.length > windowStart);
  setState({ text, chunks: kept });
  return kept;
}

/**
 * 进行中的思考默认收起，只在标题下以纯文本显示最后 3 行：不走 Markdown 解析，
 * 高度封顶不随思考增长，结束时也没有大块内容收起的跳动。新放出的字与正文一样
 * 从透明淡入。左边线与缩进对齐 `Think` 的内容区。
 */
export function ThinkingTailPreview({ content }: { content: string }) {
  const { text } = useStreamingReveal(content, true);
  const chunks = useFadeChunks(text);
  const windowStart = Math.max(0, text.length - PREVIEW_TAIL_CHARS);
  if (!text.trim()) return null;
  return (
    <div
      data-testid="thinking-tail-preview"
      className={`mt-3 flex max-h-[3lh] flex-col justify-end overflow-hidden border-l-2 border-line pl-3 whitespace-pre-wrap break-words text-fg-muted ${
        text.length > PREVIEW_MASK_MIN_CHARS
          ? "[mask-image:linear-gradient(to_bottom,transparent,black_1lh)]"
          : ""
      }`}
    >
      <div>
        {chunks.map((chunk) => (
          <span key={chunk.start} className="sd-fade-in" style={FADE_STYLE}>
            {stripMarks(
              chunk.start < windowStart ? chunk.text.slice(windowStart - chunk.start) : chunk.text,
            )}
          </span>
        ))}
      </div>
    </div>
  );
}
