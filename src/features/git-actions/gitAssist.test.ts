import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GitAssistContext } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(async () => undefined),
  byMember: {} as Record<string, { memberRoot: string; repoRoot: string | null }>,
  invokeCmd: vi.fn(),
  insertIntoComposer: vi.fn((_threadId: string, _content: unknown) => true),
  askContentInSidePane: vi.fn((_content: unknown) => true),
}));

vi.mock("../../i18n", () => ({
  tWorkspace: (key: string, options?: { count?: number }) =>
    options?.count === undefined ? `<${key}>` : `<${key}:${options.count}>`,
}));
vi.mock("../../platform/invoke", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/invoke")>();
  return { ...actual, invokeCmd: mocks.invokeCmd };
});
vi.mock("../chat/composerInsert", () => ({ insertIntoComposer: mocks.insertIntoComposer }));
vi.mock("../side-ask/sideAsk", () => ({ askContentInSidePane: mocks.askContentInSidePane }));
vi.mock("../../stores/gitStore", () => ({
  useGitStore: { getState: () => ({ refresh: mocks.refresh, byMember: mocks.byMember }) },
}));
vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => ({ activeThreadId: null, streamingByThread: {} }) },
}));
vi.mock("../../stores/modelStore", () => ({
  useModelStore: { getState: () => ({}) },
  resolveThreadModelKey: () => "m",
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: { getState: () => ({ state: null }) },
}));

import { errorNotice, KNOWN_ERRORS } from "./gitActionsNotice";
import { formatAssistMessage, handCommitToAgent, handToAgent, scenarioForCode } from "./gitAssist";
import { handleRepoChanged } from "./gitRepoEvents";
import { FORGE_ERROR } from "../../platform/forgeErrorCodes";
import { GIT_ERROR } from "../../platform/gitErrorCodes";

const CTX: GitAssistContext = {
  scenario: "merge_conflict",
  root: "D:/proj",
  branch: "main",
  operation: "merging",
  externalOp: null,
  mergeTitle: "Merge branch 'feature'",
  conflicts: ["src/a.ts", "src/b.ts"],
  files: [],
  tracking: { upstream: "origin/main", ahead: 1, behind: 0, upstream_gone: false },
  remotes: ["origin github.com/ada/repo"],
  portableGit: false,
  detail: null,
  extra: [],
} as GitAssistContext;

beforeEach(() => {
  mocks.refresh.mockClear();
  mocks.byMember = {};
  mocks.insertIntoComposer.mockClear();
  mocks.askContentInSidePane.mockClear();
});

describe("错误码映射", () => {
  it("全部 GIT_OPS_* 与 FORGE_* 都有专门文案键", () => {
    for (const code of Object.values(FORGE_ERROR)) expect(KNOWN_ERRORS.has(code)).toBe(true);
    for (const code of Object.values(GIT_ERROR)) {
      expect(KNOWN_ERRORS.has(code)).toBe(code.startsWith("GIT_OPS_"));
    }
    const notice = errorNotice(
      new CommandError({ code: ERROR_CODE.FORGE_RATE_LIMITED, message: "429", retryable: true }),
    );
    expect(notice).toMatchObject({ key: "gitActions.error.FORGE_RATE_LIMITED", detail: "429" });
    expect(errorNotice(new Error("x")).key).toBe("gitActions.error.generic");
  });
});

describe("gitAssist", () => {
  it("消息含合并标题、冲突文件和处理建议，空字段不输出", () => {
    const text = formatAssistMessage(CTX);
    expect(text.startsWith("<gitActions.assist.intro.merge_conflict>")).toBe(true);
    expect(text).toContain("- <gitActions.assist.field.merge>: Merge branch 'feature'");
    expect(text).toContain("  - src/a.ts\n  - src/b.ts");
    expect(text).toContain("origin/main ↑1 ↓0");
    expect(text).not.toContain("gitActions.assist.field.detail");
    expect(text.endsWith("<gitActions.assist.suggestion>")).toBe(true);
  });

  it("错误码 → 场景；无关错误码不提供", () => {
    expect(scenarioForCode(ERROR_CODE.GIT_OPS_HOOK_FAILED)).toBe("hook_failed");
    expect(scenarioForCode(ERROR_CODE.GIT_OPS_PROTECTED_BRANCH)).toBe("push_rejected");
    expect(scenarioForCode(ERROR_CODE.GIT_OPS_HOST_KEY_UNKNOWN)).toBe("auth_failed");
    expect(scenarioForCode(ERROR_CODE.GIT_OPS_BUSY)).toBeNull();
    expect(scenarioForCode(null)).toBeNull();
  });

  it("提交场景：用提交专属建议，宿主截断的文件补一行说明", () => {
    const text = formatAssistMessage(
      { ...CTX, scenario: "commit", operation: "none", conflicts: [], files: ["a.ts"] },
      3,
    );
    expect(text.startsWith("<gitActions.assist.intro.commit>")).toBe(true);
    expect(text).toContain("  - a.ts\n  <gitActions.assist.moreFiles:2>");
    expect(text.endsWith("<gitActions.assist.commitSuggestion>")).toBe(true);
  });

  it("只写进输入框不发送：复制到指定对话框或在新的对话框", async () => {
    mocks.invokeCmd.mockResolvedValue(CTX);
    await handToAgent(
      "D:/proj",
      { scenario: "merge_conflict", detail: null, files: [], extra: [] },
      { kind: "compose", threadId: "t2" },
    );
    expect(mocks.insertIntoComposer).toHaveBeenCalledWith("t2", formatAssistMessage(CTX));
    expect(mocks.askContentInSidePane).not.toHaveBeenCalled();

    mocks.invokeCmd.mockResolvedValue({ ...CTX, scenario: "commit" });
    await handCommitToAgent("D:/proj", ["D:/proj/a.ts"], "  fix: x ", { kind: "new" });
    expect(mocks.invokeCmd).toHaveBeenLastCalledWith(CMD.GIT_ASSIST_CONTEXT, {
      root: "D:/proj",
      request: {
        scenario: "commit",
        detail: null,
        files: ["D:/proj/a.ts"],
        extra: ["<gitActions.assist.field.draftMessage>: fix: x"],
      },
    });
    expect(mocks.askContentInSidePane).toHaveBeenCalledTimes(1);
  });

  it("输入框已卸载时报「没有打开的对话框」", async () => {
    mocks.invokeCmd.mockResolvedValue(CTX);
    mocks.insertIntoComposer.mockReturnValueOnce(false);
    const failure = await handToAgent(
      "D:/proj",
      { scenario: "merge_conflict", detail: null, files: [], extra: [] },
      { kind: "compose", threadId: "gone" },
    ).catch((e: unknown) => e);
    expect(errorNotice(failure).key).toBe("gitActions.assist.noComposer");
  });
});

describe("git_repo_changed", () => {
  it("只刷新本窗口已加载的仓库（路径比较忽略分隔符与大小写）", async () => {
    mocks.byMember = { "d:/proj": { memberRoot: "D:\\proj", repoRoot: "D:\\proj" } };
    await handleRepoChanged({ root: "d:/PROJ/", reason: "commit" });
    expect(mocks.refresh).toHaveBeenCalledWith("D:\\proj");

    mocks.refresh.mockClear();
    await handleRepoChanged({ root: "D:\\other", reason: "push" });
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});
