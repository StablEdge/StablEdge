/**
 * 对话性能基准数据（性能方案 3.1）。确定性生成：同一规格每次产出逐字节相同的段，
 * 基线与各阶段的结果才可比。
 *
 * - L：300 轮、每轮 user / thinking / 正文 / thinking_blocks，偶数轮多一组工具调用与
 *   工具后正文（150 个工具卡，其中 40 个 text_file 编辑），每 5 轮一个代码块（60 个）；
 * - XL：同结构 1000 轮；
 * - S1：单轮单段约 60KB 的正文，含 20 个代码块与 5 张表格，用于流式 Markdown。
 */
import type { ChatSegment } from "../../../../entities/chat/types";

export type BenchConversationSize = "L" | "XL";

const TURNS: Record<BenchConversationSize, number> = { L: 300, XL: 1000 };
const EDIT_TOOL_CARDS = 40;
const BASE_TIME = Date.UTC(2026, 0, 1);

const SENTENCES = [
  "这一段说明当前步骤要解决的问题，以及为什么选择这样的做法。",
  "先读取相关文件，确认现有实现的边界条件，再决定改动范围。",
  "The change keeps the public contract stable and only touches the internal path.",
  "如果后续需要回退，只要恢复这一处配置即可，不影响已经落库的数据。",
  "Measured on the benchmark machine, the result stays within the target budget.",
];

/** 线性同余，保证跨平台确定性。 */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function paragraph(rand: () => number, sentences: number): string {
  let text = "";
  for (let i = 0; i < sentences; i += 1) text += SENTENCES[Math.floor(rand() * SENTENCES.length)];
  return text;
}

function codeBlock(index: number, lines: number): string {
  const body = Array.from(
    { length: lines },
    (_, line) => `  const value${line} = compute(${index}, ${line}); // step ${line}`,
  ).join("\n");
  return `\`\`\`ts\nfunction block${index}() {\n${body}\n}\n\`\`\``;
}

function table(index: number, rows: number): string {
  const header = "| 指标 | 基线 | 目标 | 说明 |\n|---|---|---|---|";
  const body = Array.from(
    { length: rows },
    (_, row) => `| 指标 ${index}-${row} | ${row * 3} ms | ${row} ms | 第 ${row} 行 |`,
  ).join("\n");
  return `${header}\n${body}`;
}

/** 约 10KB 的一轮正文：若干段落、列表，每 5 轮一个代码块。 */
function answerMarkdown(rand: () => number, turn: number): string {
  const parts = [`## 第 ${turn + 1} 轮结论`, paragraph(rand, 6)];
  for (let i = 0; i < 8; i += 1) parts.push(paragraph(rand, 7));
  parts.push(["- 要点一：保持兼容", "- 要点二：先测量再优化", "- 要点三：可单独回退"].join("\n"));
  if (turn % 5 === 0) parts.push(codeBlock(turn, 24));
  parts.push(paragraph(rand, 5));
  return parts.join("\n\n");
}

function editInput(turn: number): string {
  const old = Array.from({ length: 12 }, (_, i) => `line ${i} of file ${turn}`).join("\n");
  return JSON.stringify({
    action: "edit",
    path: `src/module${turn}/file${turn}.ts`,
    old_string: old,
    new_string: old.replace(/line 3/, "line three"),
  });
}

export function buildBenchConversation(
  size: BenchConversationSize,
  threadId = `bench-${size}`,
): ChatSegment[] {
  const rand = seeded(size === "L" ? 7 : 11);
  const segments: ChatSegment[] = [];
  let seqNo = 0;
  let toolCards = 0;
  let editCards = 0;
  const push = (
    turnId: string,
    role: ChatSegment["role"],
    segType: ChatSegment["segType"],
    content: string,
    extra: Partial<ChatSegment> = {},
  ) => {
    seqNo += 1;
    segments.push({
      id: `seg-${threadId}-${seqNo}`,
      threadId,
      turnId,
      seqNo,
      createdAt: BASE_TIME + seqNo * 1000,
      role,
      segType,
      content,
      ...extra,
    });
  };

  for (let turn = 0; turn < TURNS[size]; turn += 1) {
    const userTurn = `turn-user-${turn}`;
    const assistantTurn = `turn-assistant-${turn}`;
    const iteration = `bench:model-iteration:${turn}`;
    push(userTurn, "user", "user", `问题 ${turn + 1}：${paragraph(rand, 3)}`);
    push(assistantTurn, "assistant", "thinking", paragraph(rand, 12), {
      modelIterationId: iteration,
    });
    push(assistantTurn, "assistant", "assistant_final", paragraph(rand, 4), {
      modelIterationId: iteration,
    });
    if (turn % 2 === 0) {
      const toolCallId = `call-${turn}`;
      const isEdit = toolCards % 3 === 0 && editCards < EDIT_TOOL_CARDS;
      if (isEdit) editCards += 1;
      const toolName = isEdit ? "text_file" : "shell";
      const input = isEdit
        ? editInput(turn)
        : JSON.stringify({ command: `rg -n pattern${turn} src` });
      push(assistantTurn, "assistant", "tool_call", input, {
        toolCallId,
        toolName,
        modelIterationId: iteration,
      });
      push(
        assistantTurn,
        "tool",
        "tool_result",
        isEdit ? '{"ok":true}' : `src/a${turn}.ts:1:match`,
        {
          toolCallId,
          toolName,
          modelIterationId: iteration,
        },
      );
      toolCards += 1;
    }
    push(assistantTurn, "assistant", "assistant_final", answerMarkdown(rand, turn), {
      modelIterationId: `${iteration}:final`,
    });
    push(
      assistantTurn,
      "assistant",
      "thinking_blocks",
      JSON.stringify([{ type: "thinking", thinking: "plan" }]),
      {
        modelIterationId: `${iteration}:final`,
      },
    );
  }
  return segments;
}

/** S1：约 60KB 的单段正文，含 20 个代码块与 5 张表格。 */
export function buildS1Answer(): string {
  const rand = seeded(3);
  const parts: string[] = ["# 单轮长回答基准"];
  for (let section = 0; section < 20; section += 1) {
    parts.push(`## 第 ${section + 1} 节`);
    for (let i = 0; i < 5; i += 1) parts.push(paragraph(rand, 8));
    parts.push(codeBlock(section, 18));
    if (section % 4 === 0) parts.push(table(section, 12));
  }
  return parts.join("\n\n");
}
