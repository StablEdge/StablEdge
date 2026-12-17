import { useEffect, useRef, useState, type RefObject } from "react";
import { splitLinesKeepEol } from "../../../shared/text/splitLinesKeepEol";
import {
  PROGRESSIVE_CHUNK_CHARS,
  PROGRESSIVE_FRAME_BUDGET_MS,
  PROGRESSIVE_HTML_CONTAINER_TAGS,
  PROGRESSIVE_MAX_STEP_GROWTH,
  PROGRESSIVE_MIN_CHARS,
  PROGRESSIVE_MIN_COST_MS,
  PROGRESSIVE_MIN_STEP,
  PROGRESSIVE_STALL_MS,
} from "./constants";

export { PROGRESSIVE_CHUNK_CHARS, PROGRESSIVE_MIN_CHARS };

/**
 * 大 Markdown 预览分块渲染（所有平台）。
 *
 * XMarkdown 一次同步解析并渲染整篇，大文档要上百毫秒，临时编辑器划到位、主编辑器打开时都会
 * 顿一下。这里把正文切成块：首块随挂载立即渲染，其余按时间片逐帧追加（每帧约
 * PROGRESSIVE_FRAME_BUDGET_MS），块便宜时一帧放多块。移植自 Mac 分支（99b9ad971 / 11b80f85c），
 * 去掉了 macOS 门控，并把那边的「每帧一块」改成按实际耗时推进。
 */

const CODE_FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const MATH_FENCE = "$$";
/** 引用式链接 / 脚注定义：分块后定义和引用可能落在不同块里，引用就解析不出来。 */
const LINK_DEFINITION_RE = /^ {0,3}\[[^\]\r\n]+\]:/m;
/** 块首不能是缩进行（列表续段、缩进代码）或列表项：切在这里会把列表或代码块拆成两段。 */
const CONTINUATION_RE = /^(?:[ \t]|[-+*][ \t]|\d{1,9}[.)][ \t])/;
const HTML_TAG_ALTERNATION = PROGRESSIVE_HTML_CONTAINER_TAGS.join("|");
const HTML_OPEN_RE = new RegExp(`<(?:${HTML_TAG_ALTERNATION})\\b`, "gi");
const HTML_CLOSE_RE = new RegExp(`</(?:${HTML_TAG_ALTERNATION})\\s*>`, "gi");

/** 逐行扫描时的块级上下文：在围栏（代码 / `$$` 公式）或 HTML 容器里时不能切。 */
interface BlockState {
  fence: string | null;
  htmlDepth: number;
}

function isBlank(line: string): boolean {
  return line.trim().length === 0;
}

function fenceOpening(line: string): string | null {
  const code = CODE_FENCE_RE.exec(line);
  if (code) return code[1];
  const trimmed = line.trim();
  if (!trimmed.startsWith(MATH_FENCE)) return null;
  // `$$ x $$` 写在一行里是完整的公式块，不开围栏。
  return trimmed.slice(MATH_FENCE.length).includes(MATH_FENCE) ? null : MATH_FENCE;
}

function closesFence(fence: string, line: string): boolean {
  const trimmed = line.trim();
  if (fence === MATH_FENCE) return trimmed.endsWith(MATH_FENCE);
  const close = CODE_FENCE_RE.exec(line);
  // 闭合围栏：同一种字符、不短于开头、整行只有围栏符（``` 里的 ~~~ 不算，反之亦然）。
  return (
    !!close && close[1][0] === fence[0] && close[1].length >= fence.length && trimmed === close[1]
  );
}

function advance(state: BlockState, line: string): void {
  if (state.fence !== null) {
    if (closesFence(state.fence, line)) state.fence = null;
    return;
  }
  const opening = fenceOpening(line);
  if (opening !== null) {
    state.fence = opening;
    return;
  }
  const opens = line.match(HTML_OPEN_RE)?.length ?? 0;
  const closes = line.match(HTML_CLOSE_RE)?.length ?? 0;
  state.htmlDepth = Math.max(0, state.htmlDepth + opens - closes);
}

function canStartChunk(next: string | undefined): boolean {
  return next !== undefined && !isBlank(next) && !CONTINUATION_RE.test(next);
}

/**
 * 只在顶层空行处切块：不在代码围栏（``` / ~~~）、`$$` 公式块、HTML 容器里，下一行也不是缩进
 * 续行或列表项；表格中间没有空行，所以不会被切开。每块至少约 `chunkChars` 字符，拼回去与原文
 * 逐字相同（CRLF、末尾无换行都保留）。
 */
export function splitMarkdownChunks(
  body: string,
  chunkChars: number = PROGRESSIVE_CHUNK_CHARS,
): string[] {
  // 不用 split(/(?<=\n)/)：macOS 12 自带 WebKit 15.x 不支持正则 lookbehind。
  const lines = splitLinesKeepEol(body);
  const chunks: string[] = [];
  const state: BlockState = { fence: null, htmlDepth: 0 };
  let current = "";
  lines.forEach((line, index) => {
    const topLevel = state.fence === null && state.htmlDepth === 0;
    if (current.length >= chunkChars && topLevel && isBlank(line)) {
      if (canStartChunk(lines[index + 1])) {
        chunks.push(current);
        current = "";
      }
    }
    current += line;
    advance(state, line);
  });
  if (current.length > 0) chunks.push(current);
  return chunks.length > 0 ? chunks : [body];
}

/** 够大、且没有引用式链接 / 脚注定义（分块后会解析不到）的文档才分块。 */
export function shouldRenderProgressively(body: string): boolean {
  return body.length >= PROGRESSIVE_MIN_CHARS && !LINK_DEFINITION_RE.test(body);
}

/** 按上一批的实际耗时换算下一帧放几块，让每帧的分块渲染大致落在 budgetMs 以内。 */
export function nextProgressiveStep(
  step: number,
  costMs: number,
  budgetMs: number = PROGRESSIVE_FRAME_BUDGET_MS,
): number {
  const cost = Math.max(costMs, PROGRESSIVE_MIN_COST_MS);
  const fitted = Math.floor((step * budgetMs) / cost);
  return Math.max(PROGRESSIVE_MIN_STEP, Math.min(fitted, step * PROGRESSIVE_MAX_STEP_GROWTH));
}

export interface ProgressiveReveal {
  /** 当前应显示的块数；全部显示后为无穷大，之后内容再变（编辑、批注）一律全量显示、不重播。 */
  shown: number;
  /** 所有块都已渲染进 DOM。跳到文末的标题 / 批注、解析批注锚点都要等它为真。 */
  complete: boolean;
}

interface Batch {
  startedAt: number;
}

/**
 * 分块推进：首块随挂载渲染，之后每帧按 {@link nextProgressiveStep} 追加一批。
 *
 * XMarkdown 先挂空壳、在随后的任务里才解析出正文，所以一批的耗时没法在 setState 时同步量出。
 * 这里用块容器（`containerRef`）的子节点变化作为「这批已落地」的信号，量出从提交到落地的实际
 * 耗时；上一批没落地前不追加（最多等 PROGRESSIVE_STALL_MS），最后一批落地后才算 complete。
 */
export function useProgressiveReveal(
  total: number,
  enabled: boolean,
  containerRef: RefObject<HTMLElement | null>,
): ProgressiveReveal {
  const initialCount = enabled ? PROGRESSIVE_MIN_STEP : Number.POSITIVE_INFINITY;
  const [count, setCount] = useState(initialCount);
  const [complete, setComplete] = useState(!enabled);
  const stepRef = useRef(PROGRESSIVE_MIN_STEP);
  const batchRef = useRef<Batch | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (complete || !container) return;
    // 首块随挂载提交，它的解析耗时也算一批，用来校准第一帧的步长。
    batchRef.current ??= { startedAt: performance.now() };
    const observer = new MutationObserver(() => {
      const batch = batchRef.current;
      if (!batch) return;
      batchRef.current = null;
      stepRef.current = nextProgressiveStep(stepRef.current, performance.now() - batch.startedAt);
    });
    observer.observe(container, { childList: true });
    return () => observer.disconnect();
  }, [complete, containerRef]);

  useEffect(() => {
    if (complete) return;
    let frame = 0;
    const tick = () => {
      // 块容器没了（渲染出错被兜底替换）：不再推进。
      if (!containerRef.current?.isConnected) {
        setComplete(true);
        return;
      }
      const now = performance.now();
      const batch = batchRef.current;
      if (batch && now - batch.startedAt < PROGRESSIVE_STALL_MS) {
        frame = requestAnimationFrame(tick);
        return;
      }
      batchRef.current = null;
      if (count >= total) {
        setComplete(true);
        return;
      }
      batchRef.current = { startedAt: now };
      setCount(Math.min(total, count + stepRef.current));
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [complete, count, total, containerRef]);

  return { shown: complete ? Number.POSITIVE_INFINITY : count, complete };
}
