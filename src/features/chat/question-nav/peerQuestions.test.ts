import { describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";

vi.mock("../../../stores/chatStore", () => ({ useChatStore: vi.fn() }));

import { collectPeerTurnIds, isPeerUserSegment } from "./peerQuestions";

function userSegment(turnId: string, metadata?: Record<string, unknown>): ChatSegment {
  return {
    id: `seg-${turnId}`,
    threadId: "t1",
    turnId,
    seqNo: 1,
    createdAt: 1,
    role: "user",
    segType: "user",
    content: "UB 会话：部署完成",
    ...(metadata ? { metadata } : {}),
  };
}

const PEER_VIEW = {
  id: "m1",
  chain_id: "c1",
  from_thread_id: "t-ub",
  from_title: "UB",
  from_workspace_uuid: null,
  to_thread_id: "t1",
  in_reply_to: null,
  hop: 1,
  body: "UB 会话：部署完成",
  created_at_ms: 1,
};

describe("peer 标识", () => {
  it("metadata.peerMessages 或 systemOrigin=peer_message 视为来信轮", () => {
    expect(isPeerUserSegment(userSegment("u1", { peerMessages: [PEER_VIEW] }))).toBe(true);
    expect(isPeerUserSegment(userSegment("u2", { systemOrigin: "peer_message" }))).toBe(true);
  });

  it("只看 metadata，不按正文开头猜：正文以「UB 会话：」开头的普通消息不算", () => {
    expect(isPeerUserSegment(userSegment("u3"))).toBe(false);
    expect(isPeerUserSegment(userSegment("u4", { peerMessages: [{ bogus: true }] }))).toBe(false);
    expect(isPeerUserSegment(userSegment("u5", { systemOrigin: "subagent_results" }))).toBe(false);
  });

  it("合并完整段列表与渲染页，去重", () => {
    const canonical = [userSegment("u1", { peerMessages: [PEER_VIEW] }), userSegment("u2")];
    const paged = [
      userSegment("u1", { peerMessages: [PEER_VIEW] }),
      userSegment("u9", { systemOrigin: "peer_message" }),
    ];
    expect([...collectPeerTurnIds(canonical, paged, undefined)].sort()).toEqual(["u1", "u9"]);
  });
});
