import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handCommitToAgent: vi.fn(async () => undefined),
  changedByPath: {} as Record<string, "modified" | "untracked">,
  chat: { focusedChatGroupId: "g1", activeThreadId: "t1" as string | null },
  activeByGroup: { g1: "t1" } as Record<string, string>,
  ids: {} as Record<string, true>,
}));

vi.mock("./gitAssist", () => ({ handCommitToAgent: mocks.handCommitToAgent }));
vi.mock("./gitActionsStore", () => ({ useGitActionsStore: { setState: vi.fn() } }));
vi.mock("../../stores/gitStore", () => ({
  useGitStore: {
    getState: () => ({
      changedByPath: mocks.changedByPath,
      repoRootForPath: (path: string) =>
        path.toLowerCase().startsWith("d:\\other") ? "D:\\other" : "D:\\proj",
    }),
  },
}));
vi.mock("../../stores/chatStore", () => ({ useChatStore: { getState: () => mocks.chat } }));
vi.mock("../../stores/chatActions/chatGroupActions", () => ({
  chatGroupActiveId: (_s: unknown, groupId: string) => mocks.activeByGroup[groupId] ?? null,
}));
vi.mock("../chat/composerInsert", () => ({
  useComposerInsertRegistry: { getState: () => ({ ids: mocks.ids }) },
}));

import {
  agentCommitFromTree,
  changedFilesUnder,
  focusedComposerThreadId,
} from "./treeCommitAssist";

beforeEach(() => {
  mocks.handCommitToAgent.mockClear();
  mocks.changedByPath = {
    "D:\\proj\\src/a.ts": "modified",
    "D:\\proj\\src/deep/b.ts": "untracked",
    "D:\\proj\\srcx/c.ts": "modified",
    "D:\\other\\z.ts": "modified",
  };
  mocks.ids = { t1: true, t2: true };
});

describe("文件树「让 Agent 提交」", () => {
  it("目录命中其下所有改动（分隔符无关），不误配同前缀的兄弟目录", () => {
    expect(changedFilesUnder(mocks.changedByPath, ["D:\\proj\\src\\"])).toEqual([
      "D:\\proj\\src/a.ts",
      "D:\\proj\\src/deep/b.ts",
    ]);
    expect(changedFilesUnder(mocks.changedByPath, ["D:/proj/srcx/c.ts"])).toEqual([
      "D:\\proj\\srcx/c.ts",
    ]);
    expect(changedFilesUnder(mocks.changedByPath, ["D:\\proj\\docs"])).toEqual([]);
  });

  it("复制到聚焦分屏的输入框；没有输入框时退到新的对话框；只取第一个仓库的文件", () => {
    agentCommitFromTree(["D:\\proj\\src", "D:\\other"], "compose");
    expect(mocks.handCommitToAgent).toHaveBeenLastCalledWith(
      "D:\\proj",
      ["D:\\proj\\src/a.ts", "D:\\proj\\src/deep/b.ts"],
      "",
      { kind: "compose", threadId: "t1" },
    );

    mocks.ids = {};
    expect(focusedComposerThreadId()).toBeNull();
    agentCommitFromTree(["D:\\proj\\src\\a.ts"], "compose");
    expect(mocks.handCommitToAgent).toHaveBeenLastCalledWith(
      "D:\\proj",
      ["D:\\proj\\src/a.ts"],
      "",
      { kind: "new" },
    );
  });

  it("所选路径下没有改动时什么也不做", () => {
    agentCommitFromTree(["D:\\proj\\docs"], "new");
    expect(mocks.handCommitToAgent).not.toHaveBeenCalled();
  });
});
