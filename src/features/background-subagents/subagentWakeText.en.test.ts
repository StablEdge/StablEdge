/**
 * 英文定稿（5831152d9 起）的唤醒正文解析；样本来源见 `wakeTextTestFixtures.ts` 顶部注释
 * （`python/app/agent/nodes/background_inbox.py` 的格式化逻辑，逐字构造）。
 */
import { describe, expect, it } from "vitest";
import {
  firstWakeWorkerId,
  isSubagentWakeText,
  parseSubagentWake,
  wakeEntryNames,
} from "./subagentWakeText";
import {
  EN_COMBINED_WAKE,
  EN_NO_CONCLUSION,
  EN_QUESTION_FOOTER,
  EN_QUESTION_HEADER,
  EN_QUESTION_WAKE,
  EN_RESULTS_FOOTER,
  EN_SUBAGENT_HEADER,
  EN_SUBAGENT_WAKE,
  EN_TASK_HEADER,
  EN_TASK_WAKE,
} from "./wakeTextTestFixtures";

/** 头尾指令文字不能出现在任何结构化字段里。 */
const INSTRUCTION_TEXTS = [
  EN_SUBAGENT_HEADER,
  EN_TASK_HEADER,
  EN_QUESTION_HEADER,
  EN_QUESTION_FOOTER,
  EN_RESULTS_FOOTER,
  "Continue with these conclusions",
  "After answering",
  "[Subagent question]",
];

function expectNoInstructionText(text: string) {
  for (const entry of parseSubagentWake(text)) {
    for (const field of [entry.name, entry.title, entry.body]) {
      for (const instruction of INSTRUCTION_TEXTS) expect(field).not.toContain(instruction);
    }
  }
}

describe("subagentWakeText（英文定稿）", () => {
  it("recognizes all three English markers", () => {
    expect(isSubagentWakeText(EN_SUBAGENT_WAKE)).toBe(true);
    expect(isSubagentWakeText(EN_TASK_WAKE)).toBe(true);
    expect(isSubagentWakeText(EN_QUESTION_WAKE)).toBe(true);
    expect(isSubagentWakeText("Background subagent results")).toBe(false);
  });

  it("parses subagent results with done / stopped by the user", () => {
    expect(parseSubagentWake(EN_SUBAGENT_WAKE)).toEqual([
      {
        name: "researcher",
        title: "Price check for A",
        status: "done",
        elapsed: "2:40",
        body: "Basic $9/mo\n\nTeam $15",
        terminal: false,
      },
      {
        name: "operator",
        title: "Fix README",
        status: "cancelled",
        elapsed: "0:12",
        body: EN_NO_CONCLUSION,
        terminal: false,
      },
    ]);
    expectNoInstructionText(EN_SUBAGENT_WAKE);
  });

  it("parses task results: failed / timed out terminal waits, sleep and a multi-line title", () => {
    const entries = parseSubagentWake(EN_TASK_WAKE);
    expect(
      entries.map(({ name, title, status, elapsed, terminal }) => ({
        name,
        title,
        status,
        elapsed,
        terminal,
      })),
    ).toEqual([
      { name: "terminal", title: "npm test", status: "error", elapsed: "0:05", terminal: true },
      { name: "terminal", title: "等待构建", status: "timeout", elapsed: "60:02", terminal: true },
      { name: "sleep", title: "看部署", status: "done", elapsed: "20:00", terminal: false },
      {
        name: "builder",
        title: "first line second line",
        status: "done",
        elapsed: "10:38",
        terminal: false,
      },
    ]);
    expect(entries[2].body).toContain("原因：看部署");
    expect(entries[3].body).toBe("done it");
    expectNoInstructionText(EN_TASK_WAKE);
  });

  it("parses a question alone and after results", () => {
    expect(parseSubagentWake(EN_QUESTION_WAKE)).toEqual([
      {
        name: "operator",
        title: "Restyle panel",
        status: "question",
        elapsed: "",
        body: "保留旧接口吗？\nA. 保留\nB. 替换",
        terminal: false,
      },
    ]);
    const combined = parseSubagentWake(EN_COMBINED_WAKE);
    expect(combined.map((entry) => entry.status)).toEqual(["done", "cancelled", "question"]);
    expect(combined[1].body).toBe(EN_NO_CONCLUSION);
    expectNoInstructionText(EN_QUESTION_WAKE);
    expectNoInstructionText(EN_COMBINED_WAKE);
  });

  it("keeps a title with quotes and corner brackets intact", () => {
    const text = `${EN_SUBAGENT_HEADER}\n\n### operator "改「样」式 "v2"" · done · took 0:01\nworker_id: w5\n\nok`;
    expect(parseSubagentWake(text)).toMatchObject([
      { name: "operator", title: '改「样」式 "v2"', status: "done", elapsed: "0:01", body: "ok" },
    ]);
    expect(wakeEntryNames(text)).toEqual(["operator"]);
  });

  it("reads worker ids and entry names in English text", () => {
    expect(firstWakeWorkerId(EN_SUBAGENT_WAKE)).toBe("w1");
    expect(firstWakeWorkerId(EN_TASK_WAKE)).toBe("call-1");
    expect(firstWakeWorkerId(EN_QUESTION_WAKE)).toBe("w9");
    expect(wakeEntryNames(EN_TASK_WAKE)).toEqual(["terminal", "sleep", "builder"]);
    const broken = `${EN_SUBAGENT_HEADER}\n\n### builder "no closing\n\n### researcher "also broken`;
    expect(parseSubagentWake(broken)).toEqual([]);
    expect(wakeEntryNames(broken)).toEqual(["builder", "researcher"]);
  });

  // sleep 等待线（sleepLineState.hasWakeRecord）按整行 `\nworker_id: <id>\n` 找唤醒记录，英文正文也必须满足。
  it("keeps whole `worker_id: <id>` lines that hasWakeRecord matches", () => {
    expect(EN_TASK_WAKE).toContain("\nworker_id: call-3\n");
    expect(EN_SUBAGENT_WAKE).toContain("\nworker_id: w1\n");
    expect(EN_QUESTION_WAKE).toContain("\nworker_id: w9\n");
  });
});
