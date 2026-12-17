import { beforeEach, describe, expect, it } from "vitest";
import { EXPORT_I18N, TOOL_ARGS_MAX_CHARS, TOOL_RESULT_MAX_CHARS } from "./constants";
import { exportThreadToMarkdown } from "./exportMarkdown";
import { markdownExportFileName, sanitizeFileTitle } from "./exportFileName";
import { fenceFor, safeMarkdownBody } from "./markdownSafe";
import { fakeT, resetSeq, seg } from "./testFixtures";

const NOW = new Date(2026, 10, 6, 12, 0, 0);
const exportOf = (segments: ReturnType<typeof seg>[]) =>
  exportThreadToMarkdown({ title: "t", segments, now: NOW, t: fakeT });

beforeEach(() => resetSeq());

describe("工具块", () => {
  it("每个调用一个 details，超长参数与结果截断并注明原长", () => {
    const longArgs = JSON.stringify({ text: "a".repeat(TOOL_ARGS_MAX_CHARS + 50) });
    const longResult = "b".repeat(TOOL_RESULT_MAX_CHARS + 10);
    const out = exportOf([
      seg("tool_call", longArgs, { turnId: "a1", toolName: "write", toolCallId: "c1" }),
      seg("tool_result", longResult, { turnId: "a1", toolCallId: "c1" }),
    ]);
    expect(out).toContain(`<summary>${EXPORT_I18N.tool}{"name":"write"}</summary>`);
    expect(out.match(/<details>/g)).toHaveLength(1);
    expect(out).toContain(`${EXPORT_I18N.truncated}{"length":${TOOL_RESULT_MAX_CHARS + 10}}`);
    expect(out).toContain(EXPORT_I18N.truncated + '{"length":');
    expect(out).not.toContain("b".repeat(TOOL_RESULT_MAX_CHARS + 1));
  });

  it("结果里含连续 6 个反引号时围栏加长到 7", () => {
    const result = "before\n``````\n</details>\nafter";
    const out = exportOf([
      seg("tool_call", "{}", { turnId: "a1", toolName: "x", toolCallId: "c1" }),
      seg("tool_result", result, { turnId: "a1", toolCallId: "c1" }),
    ]);
    expect(fenceFor(result)).toBe("```````");
    expect(out).toContain("```````\nbefore\n``````\n</details>\nafter\n```````");
    // 一行在围栏里（原样内容），另一行是导出器自己写的闭合。
    expect(out.split("\n").filter((line) => line === "</details>")).toHaveLength(2);
  });

  it("隐藏工具跳过，结果缺失时注明", () => {
    const out = exportOf([
      seg("tool_call", "{}", {
        turnId: "a1",
        toolName: "ask_user",
        toolCallId: "h1",
        metadata: { hidden: true },
      }),
      seg("tool_result", "HIDDEN_RESULT", { turnId: "a1", toolCallId: "h1" }),
      seg("tool_call", "{}", { turnId: "a1", toolName: "run", toolCallId: "c2" }),
    ]);
    expect(out).not.toContain("ask_user");
    expect(out).not.toContain("HIDDEN_RESULT");
    expect(out).toContain(EXPORT_I18N.toolResultMissing);
  });

  it("审批写一行结论", () => {
    const out = exportOf([
      seg("tool_permission", "", {
        turnId: "a1",
        metadata: { toolName: "shell", status: "approved" },
      }),
    ]);
    expect(out).toContain(`> ${EXPORT_I18N.permissionApproved}{"name":"shell"}`);
  });
});

describe("正文防注入", () => {
  it("正文里的 </details> 被转义，代码围栏内原样", () => {
    const body = "看这里 </details> 和 <summary>x</summary>\n```html\n</details>\n```";
    const out = exportOf([seg("assistant_final", body, { turnId: "a1" })]);
    expect(out).toContain("看这里 &lt;/details> 和 &lt;summary>x&lt;/summary>");
    expect(out).toContain("```html\n</details>\n```");
  });

  it("未闭合的围栏被补上", () => {
    expect(safeMarkdownBody("a\n````js\ncode")).toBe("a\n````js\ncode\n````");
  });

  it("用户和助手正文不截断", () => {
    const long = "长".repeat(TOOL_RESULT_MAX_CHARS * 3);
    const out = exportOf([seg("user", long), seg("assistant_final", long, { turnId: "a1" })]);
    expect(out.split(long)).toHaveLength(3);
  });
});

describe("附件、问答、子代理、思考", () => {
  it("附件默认只写文件名，不写绝对路径", () => {
    const out = exportOf([
      seg("user", "看 <file:f1|报告.pdf|C:\\Users\\alice\\报告.pdf>", {
        metadata: {
          imageAttachments: [
            { path: "C:\\Users\\alice\\p.png", name: "p.png", mime_type: "image/png" },
          ],
        },
      }),
    ]);
    expect(out).toContain("看 报告.pdf");
    expect(out).toContain("p.png");
    expect(out).not.toContain("alice");
    expect(out).not.toContain("file:");
  });

  it("问答的选择与自由文本导出，凭据卡不泄露", () => {
    const out = exportOf([
      seg("ask_question", "", {
        turnId: "a1",
        metadata: {
          questions: [
            {
              id: "q1",
              question: "选哪个",
              options: [{ label: "A" }, { label: "B" }],
              allowMultiple: false,
            },
            {
              id: "q2",
              question: "密码",
              options: [],
              allowMultiple: false,
              inputKind: "credential",
            },
            {
              id: "q3",
              question: "密钥",
              options: [],
              allowMultiple: false,
              inputKind: "secret_env",
            },
          ],
          answer: JSON.stringify({
            answers: [
              { question_id: "q1", selected: ["A"], free_text: "补充说明" },
              { question_id: "q2", selected: [], free_text: "PASSWORD_VALUE" },
              { question_id: "q3", selected: ["MARK"], free_text: "" },
            ],
          }),
        },
      }),
    ]);
    expect(out).toContain("A; 补充说明");
    expect(out).not.toContain("PASSWORD_VALUE");
    expect(out).not.toContain("MARK");
    expect(out.match(new RegExp(EXPORT_I18N.answerSecret, "g"))).toHaveLength(2);
  });

  it("子代理结论导出且不重复 subagent_tool 工具块；思考不出现", () => {
    const out = exportOf([
      seg("thinking", "THINKING_TEXT", { turnId: "a1" }),
      seg("tool_call", "{}", { turnId: "a1", toolName: "subagent_tool", toolCallId: "s1" }),
      seg("worker_group", "", {
        turnId: "a1",
        metadata: {
          workerGroup: {
            allDone: true,
            workers: [{ id: "w1", title: "调研", status: "done", answer: "子代理结论" }],
          },
        },
      }),
    ]);
    expect(out).toContain("子代理结论");
    expect(out).not.toContain("subagent_tool");
    expect(out).not.toContain("THINKING_TEXT");
  });

  it("后台送达的系统轮写成引用块", () => {
    const out = exportOf([
      seg("user", "结论送达", { metadata: { systemOrigin: "subagent_results" } }),
    ]);
    expect(out).toContain(`### ${EXPORT_I18N.system}\n\n> 结论送达`);
    expect(out).not.toContain(EXPORT_I18N.systemMidRound);
  });

  it("轮中送达的系统轮标出「轮中送达」，模型全文不导出", () => {
    const out = exportOf([
      seg("user", "子代理结论", {
        turnId: "a1-steer-1",
        metadata: {
          systemOrigin: "subagent_results",
          midRoundDelivery: { delivery_id: "d1", worker_ids: ["w1"] },
          modelContent: "MODEL_ONLY 全文",
        },
      }),
    ]);
    expect(out).toContain(`### ${EXPORT_I18N.systemMidRound}\n\n> 子代理结论`);
    expect(out).not.toContain(`### ${EXPORT_I18N.system}\n`);
    expect(out).not.toContain("MODEL_ONLY");
  });

  it("送达标记缺 delivery_id 时按普通系统轮导出", () => {
    const out = exportOf([
      seg("user", "结论送达", {
        metadata: { systemOrigin: "subagent_results", midRoundDelivery: { delivery_id: "" } },
      }),
    ]);
    expect(out).toContain(`### ${EXPORT_I18N.system}\n\n> 结论送达`);
    expect(out).not.toContain(EXPORT_I18N.systemMidRound);
  });
});

describe("文件名", () => {
  it("清洗非法字符、保留名与长度", () => {
    expect(sanitizeFileTitle('a<b>:c"/d\\e|f?g*', "x")).toBe("a_b__c__d_e_f_g_");
    expect(sanitizeFileTitle("con", "x")).toBe("con_");
    expect(sanitizeFileTitle("title. . ", "x")).toBe("title");
    expect(sanitizeFileTitle("   ", "未命名")).toBe("未命名");
    expect(Array.from(sanitizeFileTitle("字".repeat(200), "x"))).toHaveLength(80);
    expect(markdownExportFileName("对话", NOW, "x")).toBe("对话-20261106.md");
  });
});
