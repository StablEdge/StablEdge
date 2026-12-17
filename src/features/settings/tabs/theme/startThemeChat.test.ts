import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchSkillPresentations: vi.fn(),
  createThread: vi.fn(() => "thread-theme"),
  queueComposerInsert: vi.fn(),
  workspace: { state: { active_workspace: { uuid: "ws-1" } } } as {
    state: { active_workspace: { uuid: string } | null } | null;
  },
}));

vi.mock("../../../skills/skillPresentation", () => ({
  fetchSkillPresentations: mocks.fetchSkillPresentations,
}));
vi.mock("../../../chat/composerInsert", () => ({
  queueComposerInsert: mocks.queueComposerInsert,
}));
vi.mock("../../../../stores/chatStore", () => ({
  useChatStore: { getState: () => ({ createThread: mocks.createThread }) },
}));
vi.mock("../../../../stores/workspaceStore", () => ({
  useWorkspaceStore: { getState: () => mocks.workspace },
}));

import { startThemeChat, THEME_SKILL_NAME, themeSkillPrompt } from "./startThemeChat";

describe("startThemeChat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.workspace.state = { active_workspace: { uuid: "ws-1" } };
  });

  it("fills the skill's localized default prompt into a new thread and shows chat", async () => {
    mocks.fetchSkillPresentations.mockResolvedValue(
      new Map([[THEME_SKILL_NAME, { default_prompt: "  帮我做一套主题  " }]]),
    );
    const showChat = vi.fn();
    const threadId = await startThemeChat({ locale: "zh-CN", fallbackPrompt: "回退", showChat });
    expect(mocks.fetchSkillPresentations).toHaveBeenCalledWith("zh-CN");
    expect(mocks.createThread).toHaveBeenCalledWith("ws-1");
    expect(mocks.queueComposerInsert).toHaveBeenCalledWith("thread-theme", "帮我做一套主题");
    expect(showChat).toHaveBeenCalledTimes(1);
    expect(threadId).toBe("thread-theme");
  });

  it("falls back when the skill is missing, its prompt is empty, or the sidecar fails", async () => {
    mocks.fetchSkillPresentations.mockResolvedValueOnce(new Map());
    expect(await themeSkillPrompt("en-US", "fallback")).toBe("fallback");
    mocks.fetchSkillPresentations.mockResolvedValueOnce(
      new Map([[THEME_SKILL_NAME, { default_prompt: " " }]]),
    );
    expect(await themeSkillPrompt("en-US", "fallback")).toBe("fallback");
    mocks.fetchSkillPresentations.mockRejectedValueOnce(new Error("offline"));
    expect(await themeSkillPrompt("en-US", "fallback")).toBe("fallback");
  });

  it("creates the thread without a workspace when none is active", async () => {
    mocks.workspace.state = null;
    mocks.fetchSkillPresentations.mockRejectedValue(new Error("offline"));
    await startThemeChat({ locale: "en-US", fallbackPrompt: "Make a theme", showChat: vi.fn() });
    expect(mocks.createThread).toHaveBeenCalledWith(null);
    expect(mocks.queueComposerInsert).toHaveBeenCalledWith("thread-theme", "Make a theme");
  });
});
