import { beforeAll, describe, expect, it } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import type { PeerMessageView } from "../../generated/commands";
import { initI18n } from "../../i18n";
import {
  EN_QUESTION_WAKE,
  EN_SUBAGENT_WAKE,
  EN_TASK_WAKE,
} from "../background-subagents/wakeTextTestFixtures";
import {
  NOTICE_ENTRY_BODY_LIMIT,
  NOTICE_TEXT_LIMIT,
  NOTICE_TOTAL_BODY_LIMIT,
  isSystemNotice,
  noticeOf,
} from "./bridgeNotices";
import { isUserMessage, messageWindow, summarizeConversation } from "./snapshot";

let seq = 0;
const seg = (partial: Partial<ChatSegment>): ChatSegment => ({
  id: `s${++seq}`,
  threadId: "t1",
  turnId: `turn-${seq}`,
  seqNo: seq,
  createdAt: 100 + seq,
  role: "user",
  segType: "user",
  content: "",
  ...partial,
});
const wake = (content: string) => seg({ content, metadata: { systemOrigin: "subagent_results" } });
const peer = (overrides: Partial<PeerMessageView> = {}): PeerMessageView => ({
  id: "pm1",
  chain_id: "c1",
  from_thread_id: "thread-from",
  from_title: "查气泡",
  from_workspace_uuid: null,
  to_thread_id: "t1",
  in_reply_to: null,
  hop: 1,
  body: "## 结论\n气泡已修好",
  created_at_ms: 1,
  ...overrides,
});

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("noticeOf: subagent wake", () => {
  it("turns finished subagents into entries with a one-line fallback", () => {
    const notice = noticeOf(wake(EN_SUBAGENT_WAKE));
    expect(notice).toMatchObject({ is_user: false, kind: "notice" });
    expect(notice?.text).toBe(
      "子代理完成：researcher「Price check for A」；子代理已中止：operator「Fix README」",
    );
    expect(notice?.notice).toEqual({
      source: "subagent",
      entries: [
        {
          name: "researcher",
          title: "Price check for A",
          status: "done",
          elapsed: "2:40",
          terminal: false,
          body: "Basic $9/mo\n\nTeam $15",
        },
        {
          name: "operator",
          title: "Fix README",
          status: "cancelled",
          elapsed: "0:12",
          terminal: false,
          body: "(no conclusion produced)",
        },
      ],
    });
  });

  it("marks terminal waits", () => {
    const notice = noticeOf(wake(EN_TASK_WAKE));
    const [first, second] = notice?.notice.entries ?? [];
    expect(first).toMatchObject({ name: "terminal", status: "error", terminal: true });
    expect(second).toMatchObject({ title: "等待构建", status: "timeout", terminal: true });
    expect(notice?.text.startsWith("终端命令失败：terminal「npm test」")).toBe(true);
    expect([...(notice?.text ?? "")].length).toBeLessThanOrEqual(NOTICE_TEXT_LIMIT + 1);
  });

  it("carries subagent questions (ask_main) as question entries without elapsed", () => {
    const notice = noticeOf(wake(EN_QUESTION_WAKE));
    expect(notice?.notice.entries).toEqual([
      {
        name: "operator",
        title: "Restyle panel",
        status: "question",
        terminal: false,
        body: "保留旧接口吗？\nA. 保留\nB. 替换",
      },
    ]);
    expect(notice?.text).toBe("子代理提问：operator「Restyle panel」");
  });

  it("recognizes legacy wake text without systemOrigin", () => {
    const legacy = seg({ content: EN_SUBAGENT_WAKE });
    expect(isUserMessage(legacy)).toBe(true);
    expect(isSystemNotice(legacy)).toBe(true);
    expect(noticeOf(legacy)?.notice.source).toBe("subagent");
    const thread = { id: "t1", title: "T", createdAt: 0, updatedAt: 1 };
    const asked = seg({ content: "派个子代理" });
    const summary = summarizeConversation({
      thread,
      segments: [asked, legacy],
      streaming: false,
      statusText: null,
      failed: false,
    });
    expect(summary.ask).toBe("派个子代理");
  });

  it("clips long bodies per entry and in total", () => {
    const long = "长".repeat(NOTICE_ENTRY_BODY_LIMIT + 50);
    const blocks = [1, 2, 3, 4].map(
      (n) => `### w${n} "t${n}" · done · took 0:0${n}\nworker_id: w${n}\n\n${long}`,
    );
    const text = ["[Background subagent results] x", ...blocks].join("\n\n");
    const entries = noticeOf(wake(text))?.notice.entries ?? [];
    expect(entries).toHaveLength(4);
    expect(entries[0]).toMatchObject({ truncated: true });
    expect([...(entries[0].body ?? "")].length).toBe(NOTICE_ENTRY_BODY_LIMIT);
    const total = entries.reduce((sum, entry) => sum + [...(entry.body ?? "")].length, 0);
    expect(total).toBeLessThanOrEqual(NOTICE_TOTAL_BODY_LIMIT);
    expect(entries[3]).toEqual({
      name: "w4",
      title: "t4",
      status: "done",
      elapsed: "0:04",
      terminal: false,
      truncated: true,
    });
  });

  it("falls back to generic when the wake text cannot be parsed", () => {
    const notice = noticeOf(wake("[Background subagent results] 格式变了"));
    expect(notice?.notice).toEqual({
      source: "generic",
      body: "[Background subagent results] 格式变了",
    });
    expect(notice?.text).toBe("系统消息");
  });
});

describe("noticeOf: peer messages", () => {
  it("lists letters with preview, reply flag and fallback text", () => {
    const segment = seg({
      content: "<peer-message>…</peer-message>",
      metadata: {
        systemOrigin: "peer_message",
        peerMessages: [peer(), peer({ id: "pm2", in_reply_to: "pm0", from_title: "" })],
      },
    });
    const notice = noticeOf(segment);
    expect(notice?.text).toBe("来自 Agent：查气泡、其他对话");
    expect(notice?.notice).toEqual({
      source: "peer",
      peers: [
        {
          from_thread_id: "thread-from",
          from_title: "查气泡",
          reply: false,
          preview: "结论",
          body: "## 结论\n气泡已修好",
        },
        {
          from_thread_id: "thread-from",
          reply: true,
          preview: "结论",
          body: "## 结论\n气泡已修好",
        },
      ],
    });
  });

  it("keeps the raw text when the letters cannot be read", () => {
    const segment = seg({ content: "来信原文", metadata: { systemOrigin: "peer_message" } });
    expect(noticeOf(segment)?.notice).toEqual({ source: "peer", peers: [], body: "来信原文" });
  });
});

describe("noticeOf: other system turns", () => {
  it("question_answer → answer with the question numbers", () => {
    const segment = seg({
      content: "Q-3：用中文",
      metadata: { systemOrigin: "question_answer", questionAnswers: [{ no: "Q-3" }] },
    });
    expect(noticeOf(segment)).toMatchObject({
      text: "待确定回答 Q-3",
      notice: { source: "answer", body: "Q-3：用中文" },
    });
  });

  it("plugin_resume → plugin", () => {
    const segment = seg({ content: "继续第 2 步", metadata: { systemOrigin: "plugin_resume" } });
    expect(noticeOf(segment)?.notice).toEqual({ source: "plugin", body: "继续第 2 步" });
  });

  it("an empty user turn without attachments is a generic notice without body", () => {
    const segment = seg({ content: "  " });
    expect(noticeOf(segment)).toEqual({
      id: segment.id,
      is_user: false,
      kind: "notice",
      text: "系统消息",
      notice: { source: "generic" },
    });
  });

  it("leaves ordinary user messages and image-only turns alone", () => {
    expect(noticeOf(seg({ content: "帮我看看" }))).toBeNull();
    expect(
      noticeOf(seg({ content: "", metadata: { imageAttachments: [{ id: "i" }] } })),
    ).toBeNull();
    expect(
      noticeOf(seg({ role: "assistant", segType: "assistant_final", content: "" })),
    ).toBeNull();
  });
});

describe("messageWindow with notices", () => {
  it("interleaves notices with messages in segment order and keeps user turns as before", () => {
    const user = seg({ content: "派个子代理查一下" });
    const reply = seg({ role: "assistant", segType: "assistant_final", content: "已派出" });
    const delivered = wake(EN_SUBAGENT_WAKE);
    const final = seg({ role: "assistant", segType: "assistant_final", content: "查完了" });
    const { messages } = messageWindow([user, reply, delivered, final]);
    expect(messages.map((m) => [m.id, m.kind ?? (m.is_user ? "user" : "reply")])).toEqual([
      [user.id, "user"],
      [reply.id, "reply"],
      [delivered.id, "notice"],
      [final.id, "reply"],
    ]);
  });
});
