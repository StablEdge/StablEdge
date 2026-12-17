import { describe, expect, it } from "vitest";
import { audienceWire, mentionColleaguesWire } from "./sendAudienceWire";

const UUID = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";

describe("audienceWire", () => {
  it("maps team members and uuid mentions to wire names", () => {
    expect(
      audienceWire({
        team: { directMemberIds: ["role-a"] },
        mentionColleagues: [{ userUuid: UUID, displayName: "Bob" }],
      }),
    ).toEqual({
      team: { direct_member_ids: ["role-a"] },
      mention_colleagues: [{ user_uuid: UUID, display_name: "Bob" }],
    });
  });

  it("omits both fields when the message names nobody", () => {
    expect(audienceWire({})).toEqual({ team: undefined, mention_colleagues: undefined });
    expect(audienceWire({ team: {} }).team).toEqual({ direct_member_ids: [] });
    expect(mentionColleaguesWire([])).toBeUndefined();
    expect(audienceWire({ mentionColleagues: [] })).not.toHaveProperty("mention_colleagues");
  });
});
