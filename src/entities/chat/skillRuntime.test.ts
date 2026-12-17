import { describe, expect, it } from "vitest";

import {
  extractSkillRuntimeState,
  parseSkillRuntimeState,
  SKILL_RUNTIME_METADATA_KEY,
} from "./skillRuntime";
import type { ChatSegment } from "./types";

function segment(seqNo: number, runtime?: unknown): ChatSegment {
  return {
    id: `segment-${seqNo}`,
    threadId: "thread",
    turnId: `turn-${seqNo}`,
    seqNo,
    createdAt: seqNo,
    role: "assistant",
    segType: "assistant_final",
    content: "",
    metadata: runtime === undefined ? undefined : { [SKILL_RUNTIME_METADATA_KEY]: runtime },
  };
}

const valid = {
  skill_name: "demo",
  fingerprint: "abc",
  loaded_section_ids: ["packing"],
  last_used_at: 1,
};

describe("skill runtime metadata", () => {
  it("narrows unknown payloads without accepting body content", () => {
    expect(parseSkillRuntimeState([valid, { skill_name: 1 }])).toEqual([valid]);
  });

  it("uses latest remaining segment so branch rollback is natural", () => {
    expect(extractSkillRuntimeState([segment(1, [valid]), segment(2)])).toEqual([valid]);
    expect(extractSkillRuntimeState([segment(1, [valid]), segment(3, [])])).toEqual([]);
  });
});
