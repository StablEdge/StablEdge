/**
 * 方案甲的前端部分：补发 head 的重建位置、压缩 payload 的持久化字段、摘要段的技能运行态刷新。
 */
import { describe, expect, it, vi } from "vitest";
import type { ChatSegment, SkillRuntimeStateItem } from "../entities/chat/types";
import { extractSkillRuntimeState } from "../entities/chat/skillRuntime";
import type { ChatState } from "./chatState";
import { buildHistoryFromSegments } from "./historyBuilder";
import { compactPersistenceFields } from "./streamHandlers/streamCompact";
import { handleSkillRuntimeState } from "./streamHandlers/streamMisc";
import type { StreamContext } from "./streamHandlers/streamSegments";

vi.mock("../platform/invoke", () => ({
  invokeCmd: vi.fn(() => Promise.resolve()),
}));

const TID = "t1";
const HEAD = "<definition-head>\nscope: s\n</definition-head>";
const RESET_STATE = { v: 1, reset: true, keys: { scope: "fp" } };

function seg(seqNo: number, overrides: Partial<ChatSegment>): ChatSegment {
  return {
    id: `s${seqNo}`,
    threadId: TID,
    turnId: "a2",
    seqNo,
    createdAt: seqNo,
    role: "assistant",
    segType: "assistant_final",
    content: `c${seqNo}`,
    ...overrides,
  };
}

function summary(seqNo: number, metadata: Record<string, unknown>): ChatSegment {
  return seg(seqNo, {
    id: "sum",
    segType: "summary",
    content: "summary body",
    metadata: { attachmentsText: "", ...metadata },
  });
}

const user = (seqNo: number, turnId: string) =>
  seg(seqNo, { turnId, role: "user", segType: "user", content: `q${seqNo}` });

describe("reissued head", () => {
  it("goes right after the summary and attachments of a synchronous compaction", () => {
    const history = buildHistoryFromSegments([
      user(1, "u1"),
      summary(2, {
        attachmentsText: "skill A\n\n[HARNESS_CHECKPOINT]",
        reissueHead: HEAD,
        reissueDefinitionState: RESET_STATE,
      }),
      seg(3, { content: "after" }),
    ]);
    expect(history.map((entry) => entry.content)).toEqual([
      history[0].content,
      "skill A\n\n[HARNESS_CHECKPOINT]",
      HEAD,
      "after",
    ]);
    expect(history[2]).toEqual({
      type: "human",
      role: "user",
      content: HEAD,
      definition_state: RESET_STATE,
    });
  });

  it("goes after the retained tail of a background splice", () => {
    const history = buildHistoryFromSegments([
      user(1, "u1"),
      seg(2, { turnId: "a1", content: "old" }),
      user(3, "u2"),
      seg(4, { content: "tail" }),
      summary(5, { coversThroughSeqNo: 2, background: true, reissueHead: HEAD }),
      // 同一轮里相邻的正文段会并成一条，这里放到下一轮以便单独看位置。
      seg(6, { turnId: "a3", content: "after" }),
    ]);
    expect(history.slice(1).map((entry) => [entry.content, entry.anchor_seq])).toEqual([
      ["q3", 3],
      ["tail", 4],
      [HEAD, undefined],
      ["after", 6],
    ]);
  });

  it("is appended when nothing was produced after the compaction", () => {
    const history = buildHistoryFromSegments([user(1, "u1"), summary(2, { reissueHead: HEAD })]);
    expect(history.at(-1)?.content).toBe(HEAD);
    expect(history.at(-1)).not.toHaveProperty("definition_state");
  });

  it("is absent on legacy summaries", () => {
    const history = buildHistoryFromSegments([user(1, "u1"), summary(2, {}), seg(3, {})]);
    expect(history.map((entry) => entry.content)).toEqual([history[0].content, "c3"]);
  });

  it("carries the summarized active skills on the summary entry only", () => {
    const history = buildHistoryFromSegments([
      user(1, "u1"),
      summary(2, { activeSkills: ["docx", 3, ""] }),
    ]);
    expect(history[0].active_skills).toEqual(["docx"]);
    const without = buildHistoryFromSegments([user(1, "u1"), summary(2, {})]);
    expect(without[0]).not.toHaveProperty("active_skills");
  });
});

describe("compactPersistenceFields", () => {
  it("maps the reissued head, its state and the active skills", () => {
    expect(
      compactPersistenceFields({
        reissue_head: HEAD,
        reissue_definition_state: RESET_STATE,
        active_skills: ["a", "b"],
      }),
    ).toEqual({ reissueHead: HEAD, reissueDefinitionState: RESET_STATE, activeSkills: ["a", "b"] });
  });

  it("drops missing or malformed fields", () => {
    expect(compactPersistenceFields({})).toEqual({});
    expect(
      compactPersistenceFields({
        reissue_head: "",
        reissue_definition_state: RESET_STATE,
        active_skills: [],
      }),
    ).toEqual({});
    expect(
      compactPersistenceFields({ reissue_head: HEAD, reissue_definition_state: ["x"] }),
    ).toEqual({ reissueHead: HEAD });
  });
});

describe("skill runtime state after a splice", () => {
  const loaded = (name: string): SkillRuntimeStateItem => ({
    skill_name: name,
    fingerprint: `fp-${name}`,
    loaded_section_ids: [],
    last_used_at: 1,
  });

  it("refreshes the summary of this turn so the next turn reads the newer state", () => {
    const stale = summary(5, { coversThroughSeqNo: 2, skillRuntimeState: [loaded("old")] });
    const state = {
      segmentsByThread: { [TID]: [user(3, "u2"), seg(4, { segType: "thinking" }), stale] },
    } as Partial<ChatState> as ChatState;
    const ctx: StreamContext = {
      threadId: TID,
      assistantTurnId: "a2",
      get: () => state,
      set: (updater) => {
        Object.assign(state, typeof updater === "function" ? updater(state) : updater);
      },
      scheduleSave: vi.fn(),
    };
    // 本轮换入之后又加载了技能，但这一轮没有 assistant_final（例如中止）。
    handleSkillRuntimeState({ items: [loaded("old"), loaded("new")] }, ctx);
    expect(
      extractSkillRuntimeState(state.segmentsByThread[TID]).map((item) => item.skill_name),
    ).toEqual(["old", "new"]);
  });
});
