import { describe, expect, it } from "vitest";
import {
  firstWakeWorkerId,
  isSubagentWakeText,
  parseSubagentWake,
  QUESTION_WAKE_MARKER,
  SUBAGENT_WAKE_MARKER,
  TASK_WAKE_MARKER,
  wakeAnswerHeadline,
  wakeAnswerText,
  wakeEntryNames,
} from "./subagentWakeText";

const WAKE = [
  `${SUBAGENT_WAKE_MARKER}以下是你之前派到后台的子代理的结论（系统送达，不是用户的新消息）：`,
  "### researcher「调研 A 的定价」· 完成 · 用时 2:40\nworker_id: w1\n\n基础版 $9/月\n\n团队版 $15",
  "### operator「改 README」· 已被用户中止 · 用时 0:12\nworker_id: w2\n\n（没有产出结论）",
  "请结合这些结论继续：还在做的事接着做；全部完成时给用户一个整合后的答复。",
].join("\n\n");

const TERMINAL_WAKE = [
  `${TASK_WAKE_MARKER}以下是你之前放到后台的子代理 / 终端等待的结果（系统送达，不是用户的新消息）：`,
  "### terminal「等待构建完成」· 超时 · 用时 60:02\nworker_id: c1\n\nshell_id=sh-1 · 命令还在运行",
  "请结合这些结论继续：还在做的事接着做；全部完成时给用户一个整合后的答复。",
].join("\n\n");

describe("subagentWakeText", () => {
  it("recognizes wake text by its marker only", () => {
    expect(isSubagentWakeText(WAKE)).toBe(true);
    expect(isSubagentWakeText(TERMINAL_WAKE)).toBe(true);
    expect(isSubagentWakeText("帮我调研一下")).toBe(false);
    expect(isSubagentWakeText(undefined)).toBe(false);
  });

  it("parses one entry per subagent and drops the closing instruction", () => {
    const entries = parseSubagentWake(WAKE);
    expect(entries).toEqual([
      {
        name: "researcher",
        title: "调研 A 的定价",
        status: "done",
        elapsed: "2:40",
        body: "基础版 $9/月\n\n团队版 $15",
        terminal: false,
      },
      {
        name: "operator",
        title: "改 README",
        status: "cancelled",
        elapsed: "0:12",
        body: "（没有产出结论）",
        terminal: false,
      },
    ]);
  });

  it("marks terminal background waits and their timeout status", () => {
    expect(parseSubagentWake(TERMINAL_WAKE)).toEqual([
      {
        name: "terminal",
        title: "等待构建完成",
        status: "timeout",
        elapsed: "60:02",
        body: "shell_id=sh-1 · 命令还在运行",
        terminal: true,
      },
    ]);
  });

  it("parses ask_main questions that follow the results (or come alone)", () => {
    const questions = [
      `${QUESTION_WAKE_MARKER}你派到后台的子代理暂停了，在等你回答（系统送达，不是用户的新消息）：`,
      "### researcher「调研」提问\nworker_id: w3\n\n保留旧接口吗？\n候选答案：A. 是；B. 否",
      "回答后继续你手上的事；需要用户拍板时先问用户，再把用户的回答 reply 给它。",
    ].join("\n\n");
    const entries = parseSubagentWake(`${WAKE}\n\n${questions}`);
    expect(entries.map((entry) => entry.status)).toEqual(["done", "cancelled", "question"]);
    expect(entries[1].body).toBe("（没有产出结论）");
    expect(entries[2]).toMatchObject({
      title: "调研",
      elapsed: "",
      body: "保留旧接口吗？\n候选答案：A. 是；B. 否",
    });
    expect(isSubagentWakeText(questions)).toBe(true);
    expect(parseSubagentWake(questions)).toHaveLength(1);
  });

  it("parses headings whose title spans several lines or has backticks", () => {
    const wake = [
      `${SUBAGENT_WAKE_MARKER}以下是你之前派到后台的子代理的结论（系统送达，不是用户的新消息）：`,
      "### operator「再看一下\n`parseSubagentWake` 的」· 完成 · 用时 1:05\nworker_id: w4\n\n已修复",
      "### researcher「调研\n\t多行」提问\nworker_id: w5\n\n要继续吗？",
      "请结合这些结论继续：还在做的事接着做；全部完成时给用户一个整合后的答复。",
    ].join("\n\n");
    expect(parseSubagentWake(wake)).toEqual([
      {
        name: "operator",
        title: "再看一下 `parseSubagentWake` 的",
        status: "done",
        elapsed: "1:05",
        body: "已修复",
        terminal: false,
      },
      {
        name: "researcher",
        title: "调研 多行",
        status: "question",
        elapsed: "",
        body: "要继续吗？",
        terminal: false,
      },
    ]);
  });

  it("returns no entries for unrecognized blocks", () => {
    expect(parseSubagentWake(`${SUBAGENT_WAKE_MARKER}说明\n\n### 不是标题\n\n正文`)).toEqual([]);
  });

  // 真实数据：派活描述含换行，截断后的标题跨行，旧实现逐行匹配解析出 0 条，提示条变成空灰条。
  it("parses titles that span several lines", () => {
    const question = [
      `${QUESTION_WAKE_MARKER}你派到后台的子代理暂停了：`,
      "### builder「补丁已审过。\n① 发版强校验：在 chec」提问\nworker_id: w9\n\n选 A 还是 B？",
      "回答后继续你手上的事。",
    ].join("\n\n");
    expect(parseSubagentWake(question)).toEqual([
      {
        name: "builder",
        title: "补丁已审过。 ① 发版强校验：在 chec",
        status: "question",
        elapsed: "",
        body: "选 A 还是 B？",
        terminal: false,
      },
    ]);
    const finished = `${SUBAGENT_WAKE_MARKER}结论：\n\n### builder「第一行\n第二行」· 完成 · 用时 10:38\nworker_id: w9\n\n做完了`;
    expect(parseSubagentWake(finished)).toMatchObject([
      { name: "builder", title: "第一行 第二行", status: "done", elapsed: "10:38", body: "做完了" },
    ]);
  });

  it("lists entry names even when headings cannot be parsed", () => {
    const broken = `${SUBAGENT_WAKE_MARKER}结论：\n\n### builder「没有收尾\n\n### researcher「也坏了`;
    expect(parseSubagentWake(broken)).toEqual([]);
    expect(wakeEntryNames(broken)).toEqual(["builder", "researcher"]);
    expect(wakeEntryNames("普通文本")).toEqual([]);
  });

  it("reads the worker id of the first entry only", () => {
    expect(firstWakeWorkerId(WAKE)).toBe("w1");
    expect(firstWakeWorkerId(TERMINAL_WAKE)).toBe("c1");
    const noId = `${TASK_WAKE_MARKER}x\n\n### terminal「npm test」· 完成 · 用时 0:01\n\nok\n\n### operator「b」· 完成 · 用时 0:01\nworker_id: w2\n\nok`;
    expect(firstWakeWorkerId(noId)).toBeUndefined();
    expect(firstWakeWorkerId("普通文本")).toBeUndefined();
  });
});

describe("wakeAnswerText：inline 交付的工具结果 JSON 只给人看 answer", () => {
  const result = JSON.stringify({
    ok: true,
    action: "run",
    name: "operator",
    worker_id: "toolu_01",
    worktree: { branch: "b", changed: true },
    answer: "## 结论\nI rewrote README.md and committed it.\n\nSections:",
  });

  it("取 answer，标题行跳过 Markdown 小标题", () => {
    expect(wakeAnswerText(result)).toBe(
      "## 结论\nI rewrote README.md and committed it.\n\nSections:",
    );
    expect(wakeAnswerHeadline(result).split("\n")[0]).toBe("I rewrote README.md and committed it.");
  });

  it("被截断的 JSON 按字段取，取不到给空串；不是 JSON 原样", () => {
    expect(wakeAnswerText(result.slice(0, result.length - 20))).toContain("I rewrote README.md");
    expect(wakeAnswerText('{"ok": true, "worker_id": "w')).toBe("");
    expect(wakeAnswerText("基础版 $9/月")).toBe("基础版 $9/月");
  });
});
