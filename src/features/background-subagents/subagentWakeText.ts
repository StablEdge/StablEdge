/**
 * 后台任务唤醒轮的正文由 sidecar 生成（`background_inbox.format_background_results`）：
 * 首行是固定标记（只有子代理时是子代理的那条，含终端后台等待时是通用的那条），每个任务一段
 * `### 名称「标题」· 状态 · 用时 …`，终端任务的名称是 `terminal`。后台子代理用 ask_main 提的问题跟在
 * 结论之后（或单独成一轮），以「【子代理提问】」开头，每个问题一段 `### 名称「标题」提问`。正文原样进历史给模型看，
 * 界面按这里解析出的结构画成系统样式的提示，而不是用户气泡。
 *
 * 5831152d9 起 sidecar 改为英文定稿：标记是 `[Background subagent results]` 等，标题行是
 * `### name "title" · status · took m:ss` / `### name "title" asks`。旧对话落库的仍是中文，两种都要认。
 */
import type { SystemOrigin } from "../../generated/commands";

export const SUBAGENT_WAKE_MARKER = "【后台子代理结论送达】";
/** 唤醒轮的 `systemOrigin`，与 sidecar `FOOT_SUBAGENT_RESULTS`、Host `SystemOrigin` 同值。 */
export const SYSTEM_ORIGIN_SUBAGENT_RESULTS: SystemOrigin = "subagent_results";
export const TASK_WAKE_MARKER = "【后台任务结果送达】";
/** 与 sidecar `background_inbox.QUESTION_HEADER` 的开头同值。 */
export const QUESTION_WAKE_MARKER = "【子代理提问】";
/** 英文定稿的三种送达标题开头，与 sidecar `background_inbox.SUBAGENT_HEADER / TASK_HEADER / QUESTION_HEADER` 同值。 */
export const SUBAGENT_WAKE_MARKER_EN = "[Background subagent results]";
export const TASK_WAKE_MARKER_EN = "[Background task results]";
export const QUESTION_WAKE_MARKER_EN = "[Subagent question]";
const WAKE_MARKERS = [
  SUBAGENT_WAKE_MARKER,
  TASK_WAKE_MARKER,
  QUESTION_WAKE_MARKER,
  SUBAGENT_WAKE_MARKER_EN,
  TASK_WAKE_MARKER_EN,
  QUESTION_WAKE_MARKER_EN,
];
/** 英文结论 / 提问段的收尾语开头，与 sidecar `RESULTS_FOOTER`、`QUESTION_FOOTER` 同值。 */
const RESULTS_FOOTER_EN = "Continue with these conclusions";
const QUESTION_FOOTER_EN = "After answering, continue your own work";

export type WakeStatus = "done" | "error" | "cancelled" | "timeout" | "question";

export interface WakeEntry {
  name: string;
  title: string;
  status: WakeStatus;
  elapsed: string;
  body: string;
  terminal: boolean;
}

/** 中文旧格式与英文定稿（sidecar `_STATUS_LABELS`）的状态词映射到同一组状态。 */
const STATUS_BY_LABEL: Record<string, WakeStatus> = {
  完成: "done",
  失败: "error",
  已被用户中止: "cancelled",
  超时: "timeout",
  done: "done",
  failed: "error",
  "stopped by the user": "cancelled",
  "timed out": "timeout",
};

/**
 * 标题是派活时任务描述的截断，可能跨行（含换行的任务描述），所以标题段按 `[\s\S]` 匹配到
 * 右书名号为止；状态行其余部分仍在同一行。匹配位置固定在块首。
 */
const HEADING = /^### ([^\n「]+?)「([\s\S]*?)」· ([^\n]+?) · 用时 ([^\n]+)(?:\n|$)/;
const QUESTION_HEADING = /^### ([^\n「]+?)「([\s\S]*?)」提问(?:\n|$)/;
/** 英文定稿：`### name "title" · status · took m:ss` 与 `### name "title" asks`，标题同样可跨行。 */
const HEADING_EN = /^### ([^\n"]+?) "([\s\S]*?)" · ([^\n]+?) · took ([^\n]+)(?:\n|$)/;
const QUESTION_HEADING_EN = /^### ([^\n"]+?) "([\s\S]*?)" asks(?:\n|$)/;
const FINISHED_HEADINGS = [HEADING, HEADING_EN];
const QUESTION_HEADINGS = [QUESTION_HEADING, QUESTION_HEADING_EN];
/**
 * 唤醒正文里每个任务段的名称（中文 `### 名称「`、英文 `### name "`），结构化解析失败时仍可据此显示来源。
 */
const ENTRY_NAME = /^### ([^\n「"]+?)(?:「| ")/gm;
/** 跨行标题在提示行里压成一行显示。 */
const TITLE_WHITESPACE = /\s+/g;
const WORKER_ID_LINE = /^worker_id: .*$/m;
const WORKER_ID_VALUE = /^worker_id: (\S+)/m;
const ENTRY_SPLIT = /\n\n(?=### )/;
/** 段末的固定收尾：结论的收尾语、提问段的开头与收尾语都不属于上一个条目。 */
const TRAILERS = [
  "\n\n请结合这些结论继续",
  `\n\n${QUESTION_WAKE_MARKER}`,
  "\n\n回答后继续你手上的事",
  `\n\n${RESULTS_FOOTER_EN}`,
  `\n\n${QUESTION_WAKE_MARKER_EN}`,
  `\n\n${QUESTION_FOOTER_EN}`,
];

export function isSubagentWakeText(text: string | null | undefined): boolean {
  return WAKE_MARKERS.some((marker) => Boolean(text?.startsWith(marker)));
}

/** 几种格式里在块首匹配上的、最短的那个（跨行标题吞进正文的匹配更长）。 */
function shortestMatch(patterns: RegExp[], block: string): RegExpExecArray | null {
  return patterns
    .map((pattern) => pattern.exec(block))
    .reduce<RegExpExecArray | null>(
      (best, match) => (match && (!best || match[0].length < best[0].length) ? match : best),
      null,
    );
}

function stripTrailers(block: string): string {
  const cut = TRAILERS.map((trailer) => block.indexOf(trailer)).filter((index) => index >= 0);
  return cut.length > 0 ? block.slice(0, Math.min(...cut)) : block;
}

const bodyAfter = (block: string, heading: string) =>
  block.slice(heading.length).replace(WORKER_ID_LINE, "").trim();
const oneLine = (title: string) => title.replace(TITLE_WHITESPACE, " ").trim();

function parseBlock(block: string): WakeEntry[] {
  const finished = shortestMatch(FINISHED_HEADINGS, block);
  const question = shortestMatch(QUESTION_HEADINGS, block);
  // 标题可跨行且可能含书名号，两种标题都匹配上时取先结束的那个：另一个是把正文也吞进了标题。
  const match =
    finished && (!question || finished[0].length <= question[0].length) ? finished : null;
  if (match) {
    const [heading, name, title, statusLabel, elapsed] = match;
    return [
      {
        name,
        title: oneLine(title),
        status: STATUS_BY_LABEL[statusLabel] ?? "done",
        elapsed,
        body: bodyAfter(block, heading),
        terminal: name === "terminal",
      },
    ];
  }
  if (!question) return [];
  const [heading, name, title] = question;
  return [
    {
      name,
      title: oneLine(title),
      status: "question",
      elapsed: "",
      body: bodyAfter(block, heading),
      terminal: false,
    },
  ];
}

export function parseSubagentWake(text: string): WakeEntry[] {
  return text
    .split(ENTRY_SPLIT)
    .slice(1)
    .flatMap((block) => parseBlock(stripTrailers(block)));
}

/**
 * 第一个任务段的 `worker_id`（只在该段内找，不借后面段的）；导航据此打开子代理标签。
 * 可写实例的线程 id 不在正文里，由调用方按 worker 信息另查。
 */
export function firstWakeWorkerId(text: string): string | undefined {
  const block = text.split(ENTRY_SPLIT)[1];
  return block ? WORKER_ID_VALUE.exec(stripTrailers(block))?.[1] : undefined;
}

/** 条目的身份：同一提问重发时 sidecar 给出逐字相同的名称、标题与正文（正文含 worker_id / question_id）。 */
export function wakeEntryKey(entry: Pick<WakeEntry, "name" | "title" | "body">): string {
  return JSON.stringify([entry.name, entry.title, entry.body]);
}

const ANSWER_FIELD = /"(?:answer|summary)":\s*"((?:[^"\\]|\\.)*)/;
const HEADING_LINE = /^\s*#/;

function jsonAnswer(trimmed: string): string | null {
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object") {
      const { answer, summary } = parsed as { answer?: unknown; summary?: unknown };
      if (typeof answer === "string" && answer.trim()) return answer;
      if (typeof summary === "string" && summary.trim()) return summary;
    }
    return "";
  } catch {
    return null;
  }
}

/**
 * 给人看的结论：inline 交付的可写子代理（operator 等）送达正文是整段工具结果 JSON，取其中的 `answer`
 * （没有时取 `summary`）；被截断解析不了时按字段尽量取，取不到给空串；不是 JSON 的正文原样。
 * 只用于界面显示，`wakeEntryKey` 仍按原文算。
 */
export function wakeAnswerText(body: string): string {
  const trimmed = body.trim();
  if (!trimmed.startsWith("{")) return body;
  const parsed = jsonAnswer(trimmed);
  if (parsed !== null) return parsed;
  const match = ANSWER_FIELD.exec(trimmed);
  if (!match) return "";
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return match[1].replace(/\\n/g, "\n").replace(/\\(.)/g, "$1");
  }
}

/** 提示行标题用：结论里第一行不是 Markdown 标题的正文（「## 结论」这类小标题不当标题）。 */
export function wakeAnswerHeadline(body: string): string {
  const lines = wakeAnswerText(body).split("\n");
  return lines.filter((line) => line.trim() && !HEADING_LINE.test(line)).join("\n");
}

/** 唤醒正文里出现的任务名称（去重、按出现顺序）；没有任务段时为空。 */
export function wakeEntryNames(text: string): string[] {
  return [...new Set([...text.matchAll(ENTRY_NAME)].map((match) => match[1].trim()))];
}
