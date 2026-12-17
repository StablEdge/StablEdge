import { describe, expect, it } from "vitest";
import { parseThreadMessagesPage } from "./pageContract";

describe("parseThreadMessagesPage", () => {
  it("accepts the explicit Host DTO", () => {
    expect(
      parseThreadMessagesPage({
        segmentsJson: "[]",
        hasMore: false,
        minSeqNo: null,
        maxSeqNo: null,
        totalCount: 0,
        revision: 12,
      }),
    ).toMatchObject({ totalCount: 0, revision: 12 });
  });

  it("fails closed for malformed payloads", () => {
    expect(() => parseThreadMessagesPage({ segmentsJson: [], hasMore: "no" })).toThrow(
      "THREAD_MESSAGES_PAGE_INVALID",
    );
  });
});
