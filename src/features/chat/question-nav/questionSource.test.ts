import { describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import {
  QUESTION_WAKE_MARKER,
  SUBAGENT_WAKE_MARKER,
} from "../../background-subagents/subagentWakeText";

vi.mock("../../../stores/chatStore", () => ({ useChatStore: vi.fn() }));

import {
  CICD_WAKE_ENTRY_NAME,
  QUESTION_SOURCE,
  TERMINAL_WAKE_ENTRY_NAME,
  collectQuestionSources,
  isBackgroundTaskEntry,
  mergeSources,
  parseHostOrigin,
  sameSource,
  sourceDisplayText,
  sourceFromSegment,
  sourceFromText,
} from "./questionSource";

const WAKE = `${SUBAGENT_WAKE_MARKER}以下是结论：\n\n### operator「改样式」· 完成 · 用时 0:30\nworker_id: w-1\n\n改好了\n\n请结合这些结论继续：…`;

const LETTER = {
  id: "m1",
  chain_id: "c1",
  from_thread_id: "t-ub",
  from_title: "UB",
  from_workspace_uuid: null,
  to_thread_id: "t1",
  in_reply_to: null,
  hop: 1,
  body: "部署完成",
  created_at_ms: 42,
};

function userSegment(
  turnId: string,
  content: string,
  metadata?: Record<string, unknown>,
): ChatSegment {
  return {
    id: `seg-${turnId}`,
    threadId: "t1",
    turnId,
    seqNo: 1,
    createdAt: 7,
    role: "user",
    segType: "user",
    content,
    ...(metadata ? { metadata } : {}),
  };
}

describe("questionSource", () => {
  it("解析 Host origin，丢掉空值与类型不对的字段", () => {
    expect(
      parseHostOrigin({
        source: "peer",
        peerFromThreadId: "t-ub",
        peerFromTitle: null,
        sourceAt: 3,
        workerId: "",
      }),
    ).toEqual({ source: "peer", peerFromThreadId: "t-ub", sourceAt: 3 });
    expect(parseHostOrigin(undefined)).toEqual({});
    expect(parseHostOrigin("peer")).toEqual({});
  });

  it("按正文送达标记与 systemOrigin 判断子代理结论", () => {
    expect(sourceFromText(WAKE, undefined)).toEqual({
      source: QUESTION_SOURCE.SUBAGENT,
      workerId: "w-1",
      workerName: "operator",
      workerTitle: "改样式",
    });
    expect(sourceFromText("结论", "subagent_results")).toEqual({ source: "subagent" });
    expect(sourceFromText(`${QUESTION_WAKE_MARKER}x`, undefined).source).toBe("subagent");
    expect(sourceFromText("x", "peer_message")).toEqual({ source: "peer" });
    expect(sourceFromText("x", "question_answer")).toEqual({ source: "question_answer" });
    expect(sourceFromText("普通问题", undefined)).toEqual({});
  });

  it("已加载段：来信读第一封信，子代理带落库时间，普通段为 null", () => {
    expect(sourceFromSegment(userSegment("u1", "部署完成", { peerMessages: [LETTER] }))).toEqual({
      source: "peer",
      peerFromThreadId: "t-ub",
      peerFromTitle: "UB",
      sourceAt: 42,
    });
    expect(
      sourceFromSegment(userSegment("u2", WAKE, { systemOrigin: "subagent_results" })),
    ).toMatchObject({ source: "subagent", workerId: "w-1", sourceAt: 7 });
    expect(sourceFromSegment(userSegment("u3", "UB 会话：部署完成"))).toBeNull();
    expect(
      sourceFromSegment({ ...userSegment("u4", WAKE), segType: "assistant_final" }),
    ).toBeNull();
  });

  it("按 turnId 汇总多份段列表，同一轮取第一段", () => {
    const map = collectQuestionSources(
      [userSegment("u1", "x", { peerMessages: [LETTER] }), userSegment("u2", "普通")],
      [userSegment("u1", WAKE), userSegment("u9", WAKE)],
      undefined,
    );
    expect([...map.keys()].sort()).toEqual(["u1", "u9"]);
    expect(map.get("u1")?.source).toBe("peer");
  });

  it("合并时前者优先；来源类型冲突时不借后者的细节", () => {
    expect(
      mergeSources(
        { source: "peer", peerFromThreadId: "a" },
        { source: "peer", peerFromThreadId: "b", peerFromTitle: "B" },
      ),
    ).toEqual({ source: "peer", peerFromThreadId: "a", peerFromTitle: "B" });
    expect(mergeSources({ source: "peer" }, { source: "subagent", workerId: "w" })).toEqual({
      source: "peer",
    });
    expect(mergeSources(undefined, {}, { sourceAt: 1 })).toEqual({ sourceAt: 1 });
  });

  it("摘要：子代理取第一段结论正文，来信去掉开头栏目标记", () => {
    expect(sourceDisplayText(WAKE, { source: "subagent" })).toBe("改好了");
    expect(sourceDisplayText(`${SUBAGENT_WAKE_MARKER}说明\n正文`, { source: "subagent" })).toBe(
      "正文",
    );
    expect(sourceDisplayText("【消息互通·UI】收到", { source: "peer" })).toBe("收到");
    expect(sourceDisplayText("【不动】普通", {})).toBe("【不动】普通");
  });

  it("终端 / CI 后台等待的段名不算子代理", () => {
    expect(isBackgroundTaskEntry(TERMINAL_WAKE_ENTRY_NAME)).toBe(true);
    expect(isBackgroundTaskEntry(CICD_WAKE_ENTRY_NAME)).toBe(true);
    expect(isBackgroundTaskEntry("researcher")).toBe(false);
    expect(isBackgroundTaskEntry(undefined)).toBe(false);
  });

  it("逐字段比较来源", () => {
    expect(sameSource({ source: "peer" }, { source: "peer" })).toBe(true);
    expect(sameSource({ source: "peer" }, { source: "peer", sourceAt: 1 })).toBe(false);
  });
});
