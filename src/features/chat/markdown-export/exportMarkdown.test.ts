import { beforeEach, describe, expect, it } from "vitest";
import { projectForExport } from "./collectSegments";
import { EXPORT_I18N } from "./constants";
import { exportThreadToMarkdown } from "./exportMarkdown";

/** 注入内容所在的 metadata 键：导出的白名单投影必须把它们全部丢掉。 */
const INJECTED_METADATA_KEYS = [
  "modelContent",
  "definitionState",
  "definitionReminder",
  "reissueHead",
  "reissueDefinitionState",
  "attachmentsText",
  "skillRuntimeState",
  "wireArgs",
];
import { fakeT, resetSeq, seg } from "./testFixtures";

const NOW = new Date(2026, 10, 6, 12, 0, 0);

function exportOf(segments: Parameters<typeof exportThreadToMarkdown>[0]["segments"], extra = {}) {
  return exportThreadToMarkdown({ title: "标题", segments, now: NOW, t: fakeT, ...extra });
}

beforeEach(() => resetSeq());

describe("注入内容不出现", () => {
  it("modelContent / definitionReminder / reissueHead 等 metadata 一律不读", () => {
    const head = "<definition-head>\ntime: x\n</definition-head>";
    const user = seg("user", "用户原文", {
      turnId: "u1",
      metadata: {
        modelContent: `${head}\n<definition-body>\n用户原文\n</definition-body>`,
        definitionState: { keys: { time: "x" } },
      },
    });
    const call = seg("tool_call", '{"path":"a"}', {
      turnId: "a1",
      toolName: "read",
      toolCallId: "c1",
      metadata: { wireArgs: "SECRET_WIRE" },
    });
    const result = seg("tool_result", "ok", {
      turnId: "a1",
      toolCallId: "c1",
      metadata: {
        definitionReminder: "<definition-reminder>\nscope: y\n</definition-reminder>",
        modelContent: "MODEL_ONLY",
      },
    });
    const summary = seg("summary", "摘要正文", {
      metadata: {
        reissueHead: head,
        reissueDefinitionState: {},
        attachmentsText: "SKILL_TEXT",
        skillRuntimeState: [],
        messagesCompacted: 3,
      },
    });
    const out = exportOf([user, call, result, summary]);
    expect(out).toContain("用户原文");
    expect(out).not.toContain("definition-");
    for (const marker of ["SECRET_WIRE", "MODEL_ONLY", "SKILL_TEXT", "摘要正文"]) {
      expect(out).not.toContain(marker);
    }
  });

  it("白名单投影丢掉所有注入键，保留展示字段", () => {
    const metadata = Object.fromEntries(INJECTED_METADATA_KEYS.map((key) => [key, "INJECTED"]));
    const projected = projectForExport(
      seg("user", "原文", { metadata: { ...metadata, systemOrigin: "peer_message" } }),
    );
    expect(projected.content).toBe("原文");
    expect(projected.metadata).toEqual({ systemOrigin: "peer_message" });
    expect(JSON.stringify(projected)).not.toContain("INJECTED");
  });

  it("白名单保留轮中送达标记（导出时标「轮中送达」）", () => {
    const marker = { delivery_id: "d1", worker_ids: ["w1"] };
    const projected = projectForExport(
      seg("user", "原文", {
        metadata: {
          systemOrigin: "subagent_results",
          midRoundDelivery: marker,
          modelContent: "全文",
        },
      }),
    );
    expect(projected.metadata).toEqual({
      systemOrigin: "subagent_results",
      midRoundDelivery: marker,
    });
  });

  it("tool_result 的 reminder 只在 metadata 里，导出结果不含它", () => {
    const reminder = "<definition-reminder>\nscope: REMINDER_SCOPE\n</definition-reminder>";
    const out = exportOf([
      seg("tool_call", "{}", { turnId: "a1", toolName: "x", toolCallId: "c1" }),
      seg("tool_result", "结果正文", {
        turnId: "a1",
        toolCallId: "c1",
        metadata: { definitionReminder: reminder },
      }),
    ]);
    expect(out).toContain("结果正文");
    expect(out).not.toContain("REMINDER_SCOPE");
    expect(out).not.toContain("definition-reminder");
  });

  it("content 自带分段时只留 body，并还原转义", () => {
    const content =
      "<definition-head>\nfrom: main\n</definition-head>\n<definition-body>\n正文 &lt;definition-foot> 示例\n</definition-body>\n<definition-foot>\nx: y\n</definition-foot>";
    const out = exportOf([seg("user", content)]);
    expect(out).toContain("正文 <definition-foot> 示例");
    expect(out).not.toContain("from: main");
    expect(out).not.toContain("x: y");
  });
});

describe("全量导出：压缩前轮次保留", () => {
  it("同步压缩：摘要前的轮次全部出现，摘要正文不出现", () => {
    const segments = [
      seg("user", "第一问", { turnId: "u1" }),
      seg("assistant_final", "第一答", { turnId: "a1" }),
      seg("summary", "摘要正文", { metadata: { messagesCompacted: 2 } }),
      seg("user", "第二问", { turnId: "u2" }),
      seg("assistant_final", "第二答", { turnId: "a2" }),
    ];
    const out = exportOf(segments);
    for (const text of ["第一问", "第一答", "第二问", "第二答", EXPORT_I18N.compacted]) {
      expect(out).toContain(text);
    }
    expect(out).not.toContain("摘要正文");
  });

  it("后台压缩（coversThroughSeqNo）同样保留原文", () => {
    const u1 = seg("user", "早期问题", { turnId: "u1" });
    const a1 = seg("assistant_final", "早期回答", { turnId: "a1" });
    const u2 = seg("user", "保留尾部", { turnId: "u2" });
    const summary = seg("summary", "后台摘要", {
      metadata: { coversThroughSeqNo: a1.seqNo, messagesCompacted: 2, background: true },
    });
    const out = exportOf([u1, a1, u2, summary]);
    expect(out).toContain("早期问题");
    expect(out).toContain("早期回答");
    expect(out).not.toContain("后台摘要");
  });

  it("前缀原文被删掉后，输出摘要并注明", () => {
    const summary = seg("summary", "只剩摘要", { metadata: { messagesCompacted: 6 } });
    const out = exportOf([summary, seg("user", "后来的问题")]);
    expect(out).toContain("只剩摘要");
    expect(out).toContain(EXPORT_I18N.summaryOnly);
  });
});

describe("脱敏", () => {
  it("遮凭据，保留裸 key、邮箱与用户目录", () => {
    const user = seg(
      "user",
      "我的 key 是 sk-1234567890abcdefghijklmnop，Bearer abcdefgh12345，api_key=zzz",
    );
    const call = seg(
      "tool_call",
      JSON.stringify({ apiKey: "v1", access_token: "v2", key: "enter" }),
      {
        turnId: "a1",
        toolName: "pc",
        toolCallId: "c1",
      },
    );
    const result = seg("tool_result", "mail bob@example.com at C:\\Users\\x\\a.txt", {
      turnId: "a1",
      toolCallId: "c1",
    });
    const reply = seg("assistant_final", "按 key: enter 即可", { turnId: "a1" });
    const out = exportOf([user, call, result, reply]);
    for (const leaked of ["sk-1234567890abcdefghijklmnop", "abcdefgh12345", "zzz", "v1", "v2"]) {
      expect(out).not.toContain(leaked);
    }
    expect(out).toContain('"key": "enter"');
    expect(out).toContain("key: enter");
    expect(out).toContain("bob@example.com");
    expect(out).toContain("C:\\Users\\x\\a.txt");
  });
});

describe("页眉", () => {
  it("分叉与进行中：注明来源，半截回合不导出", () => {
    const segments = [
      seg("user", "问", { turnId: "u1" }),
      seg("assistant_final", "流式半截", { turnId: "live" }),
    ];
    const out = exportOf(segments, { forkedFromTitle: "父对话", streamingTurnId: "live" });
    expect(out).toContain(`${EXPORT_I18N.forkedFrom}{"title":"父对话"}`);
    expect(out).toContain(EXPORT_I18N.streaming);
    expect(out).not.toContain("流式半截");
  });

  it("空标题用未命名", () => {
    expect(exportThreadToMarkdown({ title: " ", segments: [], now: NOW, t: fakeT })).toContain(
      `# ${EXPORT_I18N.untitled}`,
    );
  });
});
