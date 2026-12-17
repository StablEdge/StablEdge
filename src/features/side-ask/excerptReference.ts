/**
 * 「在旁边的对话框提问」带进新对话的片段引用：选中的文字、它在原对话里的分段，以及选区前后的上下文。
 *
 * 消息文本里内联成 `<excerpt:{...}>`，正文是 JSON 对象。选中文字不足
 * {@link EXCERPT_BODY_MAX_CHARS} 字时随 marker 一起带上（`text`），否则不带，
 * 模型凭 thread_id + segment_ids 用 conversation(action="get") 回查原文。
 */

/** 选区前后各带多少字符的上下文（中英混排约 100 token）。 */
export const EXCERPT_CONTEXT_CHARS = 150;
/** 选中正文达到这个长度就不再附带，只留指向。 */
export const EXCERPT_BODY_MAX_CHARS = 2000;
const TITLE_MAX_CHARS = 80;

export interface ExcerptReference {
  title: string;
  threadId: string;
  segmentIds: string[];
  /** 选区覆盖的回合数（跨多轮选中时大于 1）。 */
  turnCount: number;
  /** 选中正文的字符数。 */
  chars: number;
  /** 选中正文；超长时为空。 */
  text: string;
  before: string;
  after: string;
}

interface ExcerptWire {
  title: string;
  thread_id: string;
  segment_ids: string[];
  turns: number;
  chars: number;
  body_included: boolean;
  text?: string;
  before: string;
  after: string;
}

const MARKER_PREFIX = "<excerpt:";
const MARKER_SUFFIX = ">";
export const EXCERPT_MARKER_RE = /<excerpt:[^>]+>/;
export const EXCERPT_REF_ATTR = "data-excerpt-ref";

/** `<` / `>` 会破坏 marker 边界，换成全角。 */
function clean(value: string): string {
  return value.replace(/</g, "＜").replace(/>/g, "＞");
}

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function excerptBodyIncluded(ref: Pick<ExcerptReference, "chars">): boolean {
  return ref.chars > 0 && ref.chars < EXCERPT_BODY_MAX_CHARS;
}

/** 选中正文按长度上限取舍：超长就不带。 */
export function excerptBody(text: string): string {
  const body = text.trim();
  return excerptBodyIncluded({ chars: body.length }) ? body : "";
}

export function serializeExcerptRef(ref: ExcerptReference): string {
  return JSON.stringify(ref);
}

export function parseExcerptRef(raw: string): ExcerptReference | null {
  try {
    return normalize(JSON.parse(raw));
  } catch {
    return null;
  }
}

function normalize(data: unknown): ExcerptReference | null {
  if (!data || typeof data !== "object") return null;
  const r = data as Record<string, unknown>;
  const threadId = typeof r.threadId === "string" ? r.threadId : r.thread_id;
  if (typeof threadId !== "string" || !threadId) return null;
  const ids = Array.isArray(r.segmentIds) ? r.segmentIds : r.segment_ids;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    title: str(r.title),
    threadId,
    segmentIds: Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [],
    turnCount: Math.max(1, num(r.turnCount ?? r.turns)),
    chars: num(r.chars),
    text: str(r.text),
    before: str(r.before),
    after: str(r.after),
  };
}

export function serializeExcerptMarker(ref: ExcerptReference): string {
  const title = collapseWhitespace(ref.title);
  const included = excerptBodyIncluded(ref) && Boolean(ref.text);
  const wire: ExcerptWire = {
    title: clean(title.length > TITLE_MAX_CHARS ? `${title.slice(0, TITLE_MAX_CHARS)}…` : title),
    thread_id: clean(ref.threadId),
    segment_ids: ref.segmentIds.map(clean),
    turns: ref.turnCount,
    chars: ref.chars,
    body_included: included,
    ...(included ? { text: clean(ref.text) } : {}),
    before: clean(ref.before),
    after: clean(ref.after),
  };
  return `${MARKER_PREFIX}${JSON.stringify(wire)}${MARKER_SUFFIX}`;
}

export function parseExcerptMarker(marker: string): ExcerptReference | null {
  if (!marker.startsWith(MARKER_PREFIX) || !marker.endsWith(MARKER_SUFFIX)) return null;
  try {
    return normalize(JSON.parse(marker.slice(MARKER_PREFIX.length, -MARKER_SUFFIX.length)));
  } catch {
    return null;
  }
}
