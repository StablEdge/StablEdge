import { describe, expect, it } from "vitest";

import type { CompositeMemberInfo, WorkspaceInfo } from "../../../generated/commands";
import {
  compositeCandidates,
  draftsFromMembers,
  orderedMemberInputs,
  setMemberRoleDraft,
  toggleMemberDraft,
  type CompositeMemberDrafts,
} from "./compositeMemberDrafts";
import { COMPOSITE_MAX_MEMBERS } from "./constants";

function workspace(uuid: string, kind = "local"): WorkspaceInfo {
  return {
    uuid,
    name: uuid,
    path: `/${uuid}`,
    kind,
    ssh_profile_id: null,
    created_at: "1",
    last_opened_at: "1",
    is_pinned: false,
    availability: "available",
    archived_at: null,
  };
}

function member(uuid: string, role = ""): CompositeMemberInfo {
  return {
    workspace_uuid: uuid,
    name: uuid,
    path: `/${uuid}`,
    kind: "local",
    ssh_profile_id: null,
    role_description: role,
  };
}

function selectAll(uuids: string[]): CompositeMemberDrafts {
  return Object.fromEntries(uuids.map((uuid) => [uuid, { selected: true, roleDescription: "" }]));
}

describe("联调组成员草稿", () => {
  it("候选里排除联调组自身，避免嵌套", () => {
    const candidates = compositeCandidates([
      workspace("a"),
      workspace("group", "composite"),
      workspace("b", "ssh"),
    ]);
    expect(candidates.map((w) => w.uuid)).toEqual(["a", "b"]);
  });

  it("到达上限后继续勾选不生效，已选的不被顶替", () => {
    const candidates = Array.from({ length: COMPOSITE_MAX_MEMBERS + 1 }, (_, i) =>
      workspace(`p${i}`),
    );
    const full = selectAll(candidates.slice(0, COMPOSITE_MAX_MEMBERS).map((w) => w.uuid));

    const next = toggleMemberDraft(full, `p${COMPOSITE_MAX_MEMBERS}`, candidates);
    expect(next).toBe(full);

    // 取消勾选永远放行，否则用户在上限处会被卡死。
    expect(toggleMemberDraft(full, "p0", candidates).p0.selected).toBe(false);
  });

  it("改职责描述不影响勾选状态", () => {
    const drafts = setMemberRoleDraft(selectAll(["a"]), "a", " 订单服务 ");
    expect(drafts.a).toEqual({ selected: true, roleDescription: " 订单服务 " });
    expect(orderedMemberInputs(drafts, [workspace("a")])[0].role_description).toBe("订单服务");
  });

  it("留在组里的成员保持原顺序，新加的排在后面", () => {
    const candidates = [workspace("a"), workspace("b"), workspace("c")];
    // 组内原顺序是 c → a；此刻把 b 也加进来。
    const drafts = { ...draftsFromMembers([member("c"), member("a")]), ...selectAll(["b"]) };

    const inputs = orderedMemberInputs(drafts, candidates, ["c", "a"]);
    expect(inputs.map((m) => m.workspace_uuid)).toEqual(["c", "a", "b"]);
  });

  it("移出的成员不再出现，其余顺序不因此重排", () => {
    const candidates = [workspace("a"), workspace("b"), workspace("c")];
    const drafts = draftsFromMembers([member("c"), member("a"), member("b")]);

    const inputs = orderedMemberInputs(toggleMemberDraft(drafts, "a", candidates), candidates, [
      "c",
      "a",
      "b",
    ]);
    expect(inputs.map((m) => m.workspace_uuid)).toEqual(["c", "b"]);
  });

  it("现有成员的职责描述作为初值带进草稿", () => {
    expect(draftsFromMembers([member("a", "网关")])).toEqual({
      a: { selected: true, roleDescription: "网关" },
    });
  });
});
