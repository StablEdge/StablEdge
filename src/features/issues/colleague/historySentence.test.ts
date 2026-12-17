import { describe, expect, it } from "vitest";
import { issueRecord } from "../issueTestFixtures";
import { HISTORY_SENTENCE_KEY, colleagueHistorySentence } from "./historySentence";

function withColleague(userUuid: string, display: string) {
  return {
    ...issueRecord(),
    colleague: { assigneeUserUuid: userUuid, assigneeDisplay: display, role: "assigner" },
  } as ReturnType<typeof issueRecord>;
}

describe("派给同事的历史整句（Q275）", () => {
  it("已派发给 <显示名>：显示名取映射里同一个人", () => {
    const sentence = colleagueHistorySentence(
      { kind: "dispatched", text: "colleague:u-bob" },
      withColleague("u-bob", "Bob"),
    );
    expect(sentence).toEqual({ key: HISTORY_SENTENCE_KEY.dispatchedTo, name: "Bob" });
  });

  it("取不到显示名（换了人、没映射、空名）：已派发给同事，不显示 ID", () => {
    for (const issue of [
      withColleague("u-alice", "Alice"),
      issueRecord(),
      withColleague("u-bob", " "),
    ]) {
      const sentence = colleagueHistorySentence(
        { kind: "dispatched", text: "colleague:u-bob" },
        issue,
      );
      expect(sentence).toEqual({ key: HISTORY_SENTENCE_KEY.dispatchedToSomeone });
      expect(JSON.stringify(sentence)).not.toContain("u-bob");
    }
  });

  // 派发失败按同事分享错误码分档的用例见 historySentence.share.test.ts。

  it("派给 Agent 的 dispatched 与其他条目不换句", () => {
    expect(colleagueHistorySentence({ kind: "dispatched", text: "t-1" }, undefined)).toBeNull();
    expect(colleagueHistorySentence({ kind: "note", text: "x" }, undefined)).toBeNull();
  });
});
