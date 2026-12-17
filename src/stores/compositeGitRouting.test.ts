import { describe, expect, it } from "vitest";
import { isPathInsideMember, localGitMembers, resolveMemberForPath } from "./compositeGitRouting";

describe("compositeGitRouting", () => {
  const parent = { path: "D:\\ws\\parent", kind: "local" };
  const child = { path: "D:\\ws\\parent\\repo", kind: "local" };
  const ssh = { path: "/home/svc", kind: "ssh" };

  it("matches Windows paths case-insensitively for local members", () => {
    expect(isPathInsideMember("d:/ws/parent/src/a.ts", parent)).toBe(true);
    expect(isPathInsideMember("D:\\ws\\parent\\src\\a.ts", parent)).toBe(true);
  });

  it("prefers the longest nested member root", () => {
    expect(resolveMemberForPath("D:\\ws\\parent\\repo\\src\\a.ts", [parent, child])).toEqual(child);
    expect(resolveMemberForPath("D:\\ws\\parent\\plugin\\x.ts", [parent, child])).toEqual(parent);
  });

  it("skips SSH members unless explicitly included", () => {
    expect(resolveMemberForPath("/home/svc/a.ts", [parent, ssh])).toBeNull();
    expect(resolveMemberForPath("/home/svc/a.ts", [parent, ssh], { includeSsh: true })).toEqual(
      ssh,
    );
    expect(localGitMembers([parent, ssh, child])).toEqual([parent, child]);
  });
});
