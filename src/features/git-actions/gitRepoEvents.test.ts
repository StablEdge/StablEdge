// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENT } from "../../platform/events";
import { type MemberGitSnapshot, useGitStore } from "../../stores/gitStore";
import { handleRepoChanged, knownMemberRoot, useGitRepoChangedRefresh } from "./gitRepoEvents";

const listenMock = vi.hoisted(() => ({
  handler: null as null | ((event: { payload: { root: string; reason: string } }) => void),
  unlisten: vi.fn(),
}));

vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(async (_event: string, handler: typeof listenMock.handler) => {
    listenMock.handler = handler;
    return listenMock.unlisten;
  }),
}));

import { listenHostEvent } from "../../platform/listen";

function snapshot(memberRoot: string, repoRoot: string | null): MemberGitSnapshot {
  return { memberRoot, repoRoot } as MemberGitSnapshot;
}

const refresh = vi.fn(async () => {});
const originalRefresh = useGitStore.getState().refresh;

beforeEach(() => {
  refresh.mockClear();
  listenMock.handler = null;
  listenMock.unlisten.mockClear();
  useGitStore.setState({
    byMember: {
      "d:/ws/app": snapshot("D:\\ws\\app", "D:\\ws"),
      "d:/other": snapshot("D:\\other", null),
    },
    refresh,
  });
});

afterEach(() => {
  useGitStore.setState({ byMember: {}, refresh: originalRefresh });
});

describe("git_repo_changed 刷新", () => {
  it("按成员根或仓库根匹配本窗口已加载的快照，忽略大小写与分隔符", () => {
    expect(knownMemberRoot("d:/ws/app")).toBe("D:\\ws\\app");
    expect(knownMemberRoot("D:\\WS")).toBe("D:\\ws\\app");
    expect(knownMemberRoot("D:\\unknown")).toBeNull();
  });

  it("认识的仓库用匹配到的成员根重拉状态，不认识的不刷新", async () => {
    await handleRepoChanged({ root: "D:\\ws", reason: "commit" });
    expect(refresh).toHaveBeenCalledWith("D:\\ws\\app");
    refresh.mockClear();
    expect(handleRepoChanged({ root: "E:\\elsewhere", reason: "push" })).toBeUndefined();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("hook 订阅 EVENT.HOST.GIT_REPO_CHANGED，事件到达即刷新，卸载时退订", async () => {
    const { unmount } = renderHook(() => useGitRepoChangedRefresh());
    await vi.waitFor(() => expect(listenMock.handler).not.toBeNull());
    expect(vi.mocked(listenHostEvent).mock.calls[0]?.[0]).toBe(EVENT.HOST.GIT_REPO_CHANGED);

    listenMock.handler?.({ payload: { root: "d:/other", reason: "merge" } });
    expect(refresh).toHaveBeenCalledWith("D:\\other");

    unmount();
    expect(listenMock.unlisten).toHaveBeenCalledTimes(1);
  });
});
