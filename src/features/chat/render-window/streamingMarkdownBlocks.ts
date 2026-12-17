/**
 * 流式 Markdown 的定稿块切分（`docs/fix&optimize/对话窗口性能结构改造方案.md` 5.4）。
 *
 * 流式期间正文只会追加。已经写完的顶层块之后不会再变，按原文冻结、只渲染一次；
 * 每次合帧只重新解析末尾的在写块。切分点是代码围栏 / 数学块之外的空行，且满足：
 * - 空行之后已经出现了下一行的开头（否则还不知道下一块是不是同一结构的延续）；
 * - 下一行不是缩进续行，也不是紧接在列表后的列表项（松散列表拆开会断成两个列表）。
 * 未闭合的围栏、数学块整体留在在写块里。流结束后调用方改走整段非流式渲染，
 * 最终排版与不切分时一致。
 */

export interface StreamingMarkdownSplit {
  /** 本次切分基于的完整文本。 */
  content: string;
  /** 已定稿的块；拼接起来等于 `content.slice(0, frozenEnd)`。 */
  frozen: string[];
  frozenEnd: number;
  /** 在写块：`content.slice(frozenEnd)`。 */
  live: string;
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const LIST_ITEM_RE = /^(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;
const MATH_FENCE = "$$";

function isBlank(line: string): boolean {
  return line.trim().length === 0;
}

/** 未写完的行：以列表标记可能的字符开头时，要等它长到足以区分。 */
function isDecidable(partial: string): boolean {
  if (!partial || isBlank(partial)) return false;
  return partial.length >= 12 || !/^[-*+\d]/.test(partial);
}

function continuesPrevious(nextLine: string, lastLine: string): boolean {
  if (/^\s/.test(nextLine)) return true;
  return LIST_ITEM_RE.test(nextLine) && (LIST_ITEM_RE.test(lastLine) || /^\s/.test(lastLine));
}

/** 从 `start`（必须是块边界，即围栏 / 数学块之外）开始扫描，返回新增的定稿块。 */
function scanFrom(content: string, start: number): { blocks: string[]; end: number } {
  const blocks: string[] = [];
  let blockStart = start;
  let pos = start;
  let fence: { char: string; length: number } | null = null;
  let inMath = false;
  let lastContentLine = "";
  /** 块内容之后、下一块开始之前的空行末尾位置；-1 表示当前不在空行之后。 */
  let boundary = -1;

  while (pos < content.length) {
    const newline = content.indexOf("\n", pos);
    if (newline === -1) {
      // 末行未写完：开头足以判定不是续行时，空行之前的块即可定稿。
      const partial = content.slice(pos);
      if (
        boundary !== -1 &&
        !fence &&
        !inMath &&
        isDecidable(partial) &&
        !continuesPrevious(partial, lastContentLine)
      ) {
        blocks.push(content.slice(blockStart, boundary));
        blockStart = boundary;
      }
      break;
    }
    const line = content.slice(pos, newline);
    const lineEnd = newline + 1;

    if (fence) {
      const close = FENCE_RE.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        if (line.trim() === close[1]) fence = null;
      }
      lastContentLine = line;
      pos = lineEnd;
      continue;
    }
    if (inMath) {
      if (line.trim() === MATH_FENCE) inMath = false;
      lastContentLine = line;
      pos = lineEnd;
      continue;
    }

    if (isBlank(line)) {
      if (lastContentLine) boundary = lineEnd;
      pos = lineEnd;
      continue;
    }

    if (boundary !== -1 && !continuesPrevious(line, lastContentLine)) {
      blocks.push(content.slice(blockStart, boundary));
      blockStart = boundary;
    }
    boundary = -1;

    const open = FENCE_RE.exec(line);
    if (open) fence = { char: open[1][0], length: open[1].length };
    else if (line.trim() === MATH_FENCE) inMath = true;
    lastContentLine = line;
    pos = lineEnd;
  }
  return { blocks, end: blockStart };
}

export interface OpenFence {
  /** 开围栏行标记后的信息串，如 `ts`、`ts:src/a.ts`、`python title="a.py"`。 */
  info: string;
  /** 开围栏行之后已写出的全部文本。 */
  body: string;
}

/**
 * 在写块以未闭合的代码围栏结尾时返回该围栏；否则返回 null。
 * 在写块很短，每帧整块扫描即可。
 */
export function openStreamingFence(live: string): OpenFence | null {
  let fence: { char: string; length: number } | null = null;
  let info = "";
  let bodyStart = 0;
  let pos = 0;
  while (pos < live.length) {
    const newline = live.indexOf("\n", pos);
    const line = newline === -1 ? live.slice(pos) : live.slice(pos, newline);
    const lineEnd = newline === -1 ? live.length : newline + 1;
    const marker = FENCE_RE.exec(line);
    if (fence) {
      if (
        marker &&
        marker[1][0] === fence.char &&
        marker[1].length >= fence.length &&
        line.trim() === marker[1]
      ) {
        fence = null;
      }
    } else if (marker && newline !== -1) {
      fence = { char: marker[1][0], length: marker[1].length };
      info = line.slice(marker[0].length).trim();
      bodyStart = lineEnd;
    }
    pos = lineEnd;
  }
  return fence ? { info, body: live.slice(bodyStart) } : null;
}

/**
 * 增量切分：`previous` 是同一段流式文本上一次的结果。新文本以旧文本为前缀时
 * 只从上次的定稿边界往后扫描；否则（撤回、编辑）从头重切。
 */
export function splitStreamingMarkdown(
  content: string,
  previous?: StreamingMarkdownSplit | null,
): StreamingMarkdownSplit {
  if (previous && previous.content === content) return previous;
  const reuse = previous && content.startsWith(previous.content);
  const base = reuse ? previous.frozenEnd : 0;
  const { blocks, end } = scanFrom(content, base);
  const frozen =
    reuse && blocks.length === 0 ? previous.frozen : [...(reuse ? previous.frozen : []), ...blocks];
  return { content, frozen, frozenEnd: end, live: content.slice(end) };
}
