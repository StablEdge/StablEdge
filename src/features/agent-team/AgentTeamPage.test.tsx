import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CMD } from "../../platform/commands";
import type { RenderTurn } from "../../entities/chat/renderTypes";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("./OfficeChatCard", () => ({ OfficeChatCard: () => null }));
vi.mock("../../components/Chat/MessageRenderBlocks", () => ({
  AssistantOutputBlock: ({ content }: { content: string }) => <div>{content}</div>,
}));
vi.mock("../../components/Chat/AssistantTurnBody", () => ({
  AssistantTurnBody: ({ turn }: { turn: RenderTurn }) => (
    <div>{turn.parts.map((part) => (part.type === "output" ? part.content : "")).join("")}</div>
  ),
}));
vi.mock("../../components/Chat/FileOutputGroup", () => ({ FileOutputGroup: () => null }));

import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { useChatStore } from "../../stores/chatStore";
import { AgentTeamPage } from "./AgentTeamPage";
import { LIBRARY_STATUS, MEMBER_STATE } from "./constants";
import { mentionTargets } from "./mentions";
import { useOfficeStore } from "./officeStore";
import { scopedLocalStorage } from "../../platform/scopedStorage";
import { STORAGE_KEY } from "../../platform/storage";
import { hasSeenTeamIntro, markTeamIntroSeen } from "./teamIntroLayout";
import { ROLE_COLORS, ROLE_PRESETS } from "./roleAppearance";
import { useTeamLibraryStore } from "./teamLibraryStore";
import { seedLibrary, testRole, testTeam } from "./teamTestHost";

const LEAD = testRole("lead", "组长");
const WRITER = testRole("writer", "写手");
const TEAM = testTeam("t1", LEAD.id, [WRITER.id]);

/** 放一间绑到 TEAM 的真实办公室。 */
function seedOffice(title = "x") {
  useChatStore.setState({ ensureThreadHydrated: () => Promise.resolve() });
  useOfficeStore.setState({
    offices: [
      {
        threadId: "office-1",
        teamId: TEAM.id,
        title,
        createdAt: 1,
        updatedAt: 1,
        workspaceUuid: null,
      },
    ],
  });
}

/** 宿主按原样存下发来的输入，补上 id。 */
function echoHost() {
  invokeCmd.mockImplementation((cmd: string, args: Record<string, unknown>) => {
    if (cmd === CMD.TEAM_ROLE_SAVE) {
      const role = args.role as { id: string | null };
      return Promise.resolve({ ...role, id: role.id ?? "new-role", createdAt: 1, updatedAt: 1 });
    }
    if (cmd === CMD.TEAM_SAVE) {
      const team = args.team as { id: string | null };
      return Promise.resolve({ ...team, id: team.id ?? "new-team", createdAt: 1, updatedAt: 1 });
    }
    if (cmd === CMD.THREAD_CREATE) {
      return Promise.resolve({ id: args.id, title: args.title, created_at: 1, updated_at: 1 });
    }
    if (cmd === CMD.TEAM_CONVERSATION_BIND) {
      return Promise.resolve({ threadId: args.threadId, teamId: args.teamId, createdAt: 1 });
    }
    return Promise.reject(new Error(cmd));
  });
}

describe("AgentTeamPage", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    seedLibrary([LEAD, WRITER], [TEAM]);
    useOfficeStore.setState({ status: LIBRARY_STATUS.READY, offices: [] });
    markTeamIntroSeen();
  });

  it("第一次进来先放开场，点「开始体验」后进办公室，之后不再出现", () => {
    scopedLocalStorage.removeItem(STORAGE_KEY.SE_TEAM_INTRO_SEEN_V1);
    const matchMedia = vi
      .spyOn(window, "matchMedia")
      .mockReturnValue({ matches: true } as MediaQueryList);
    try {
      const { unmount } = render(<AgentTeamPage />);
      expect(screen.queryByText("agentTeam.conv.empty")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "agentTeam.intro.start" }));
      expect(screen.getByText("agentTeam.conv.empty")).toBeInTheDocument();
      expect(hasSeenTeamIntro()).toBe(true);
      unmount();

      render(<AgentTeamPage />);
      expect(screen.queryByRole("button", { name: "agentTeam.intro.start" })).toBeNull();
    } finally {
      matchMedia.mockRestore();
    }
  });

  it("开场时切子页也算看过", () => {
    scopedLocalStorage.removeItem(STORAGE_KEY.SE_TEAM_INTRO_SEEN_V1);
    render(<AgentTeamPage />);
    expect(screen.getByRole("button", { name: "agentTeam.intro.start" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "agentTeam.tab.teams" }));
    expect(screen.queryByRole("button", { name: "agentTeam.intro.start" })).toBeNull();
    expect(hasSeenTeamIntro()).toBe(true);
  });

  it("默认进办公室；没有办公室时只给新建入口，不放示例群聊", () => {
    render(<AgentTeamPage />);
    expect(screen.getByRole("tab", { name: "agentTeam.tab.conversations" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("agentTeam.conv.empty")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "agentTeam.office.scene" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "agentTeam.chat.placeholder" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "agentTeam.tab.teams" }));
    expect(screen.getByRole("button", { name: new RegExp(TEAM.name) })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "agentTeam.tab.roles" }));
    expect(screen.getByRole("button", { name: new RegExp(WRITER.name) })).toBeInTheDocument();
  });

  it("删除仍被团队引用的角色时，显示宿主带回的团队名并保留角色", async () => {
    invokeCmd.mockImplementation((cmd: string) =>
      cmd === CMD.TEAM_ROLE_DELETE
        ? Promise.resolve({ deleted: false, blockingTeams: [TEAM.name] })
        : Promise.reject(new Error(cmd)),
    );
    render(<AgentTeamPage />);
    fireEvent.click(screen.getByRole("tab", { name: "agentTeam.tab.roles" }));
    fireEvent.click(screen.getByRole("button", { name: new RegExp(WRITER.name) }));
    fireEvent.click(screen.getByRole("button", { name: "agentTeam.common.delete" }));

    expect(await screen.findByText("agentTeam.roles.deleteBlocked")).toBeInTheDocument();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.TEAM_ROLE_DELETE, expect.anything());
    expect(useTeamLibraryStore.getState().roles).toHaveLength(2);
  });

  it("在编辑栏套用官方预设、换颜色，保存后角色外观更新", async () => {
    echoHost();
    render(<AgentTeamPage />);
    fireEvent.click(screen.getByRole("tab", { name: "agentTeam.tab.roles" }));
    fireEvent.click(screen.getByRole("button", { name: new RegExp(WRITER.name) }));
    fireEvent.click(screen.getByRole("button", { name: "agentTeam.look.preset.sweet" }));
    fireEvent.click(screen.getByRole("tab", { name: "agentTeam.look.tab.color" }));
    fireEvent.click(screen.getAllByRole("button", { name: "agentTeam.look.option" })[4]);
    fireEvent.click(screen.getByRole("button", { name: "agentTeam.common.save" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const saved = useTeamLibraryStore.getState().roles.find((item) => item.id === WRITER.id);
    expect(saved?.appearance).toEqual({ ...ROLE_PRESETS.sweet, color: ROLE_COLORS[4].id });
  });

  it("新建团队含负责人最多 12 人，选满后其余角色不能再点", async () => {
    const roles = Array.from({ length: 13 }, (_, i) => testRole(`r${i}`, `角色${i}`));
    seedLibrary(roles, []);
    echoHost();
    render(<AgentTeamPage />);
    fireEvent.click(screen.getByRole("tab", { name: "agentTeam.tab.teams" }));
    fireEvent.click(screen.getAllByRole("button", { name: /agentTeam\.teams\.new/ })[0]);
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getAllByRole("textbox")[0], { target: { value: "大组" } });

    const pickButtons = dialog
      .getAllByRole("button")
      .filter((button) => /角色\d+/.test(button.textContent ?? ""));
    const memberButtons = pickButtons.slice(roles.length);
    expect(memberButtons).toHaveLength(12);
    for (const button of memberButtons.slice(0, 11)) fireEvent.click(button);
    expect(memberButtons[11]).toBeDisabled();

    // 预算默认不限；切到设上限才出输入框，填超范围的数不能建。
    expect(dialog.getByRole("radio", { name: "agentTeam.teams.budgetUnlimited" })).toBeChecked();
    expect(dialog.queryByRole("spinbutton")).toBeNull();
    fireEvent.click(dialog.getByRole("radio", { name: "agentTeam.teams.budgetLimited" }));
    fireEvent.change(dialog.getByRole("spinbutton"), { target: { value: "1" } });
    const create = dialog.getByRole("button", { name: "agentTeam.teams.create" });
    expect(create).toBeDisabled();
    fireEvent.click(dialog.getByRole("radio", { name: "agentTeam.teams.budgetUnlimited" }));

    fireEvent.click(create);
    await waitFor(() => expect(useTeamLibraryStore.getState().teams).toHaveLength(1));
    const [, args] = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.TEAM_SAVE)!;
    expect(args.team.memberRoleIds).toHaveLength(11);
    expect(args.team.leadRoleId).toBe("r0");
    expect(args.team.limits).toEqual({ budgetTokens: 0 });
  });

  it("编辑团队：预先填好，可改名称、预算和成员，移出成员时提示发言保留", async () => {
    const reviewer = testRole("reviewer", "审稿");
    seedLibrary([LEAD, WRITER, reviewer], [TEAM]);
    echoHost();
    render(<AgentTeamPage />);
    fireEvent.click(screen.getByRole("tab", { name: "agentTeam.tab.teams" }));
    fireEvent.click(screen.getByRole("button", { name: new RegExp(TEAM.name) }));
    fireEvent.click(screen.getByRole("button", { name: "agentTeam.teams.edit" }));

    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("agentTeam.teams.editTitle")).toBeInTheDocument();
    const [nameInput] = dialog.getAllByRole("textbox");
    expect(nameInput).toHaveValue(TEAM.name);
    fireEvent.change(nameInput, { target: { value: "新组名" } });
    fireEvent.change(dialog.getByRole("spinbutton"), { target: { value: "300000" } });

    // 负责人和成员两栏都列着这两个角色，成员栏在后面。
    const memberPick = (name: string) =>
      dialog.getAllByRole("button", { name: new RegExp(name) }).at(-1)!;
    expect(memberPick(WRITER.name)).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(memberPick(WRITER.name));
    fireEvent.click(memberPick(reviewer.name));
    expect(dialog.getByText("agentTeam.teams.removedMemberNote")).toBeInTheDocument();

    fireEvent.click(dialog.getByRole("button", { name: "agentTeam.common.save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [, args] = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.TEAM_SAVE)!;
    expect(args.team).toMatchObject({
      id: TEAM.id,
      name: "新组名",
      leadRoleId: LEAD.id,
      memberRoleIds: [reviewer.id],
      limits: { budgetTokens: 300_000 },
    });
  });

  it("宿主拒绝保存团队时显示原因，不关窗口", async () => {
    invokeCmd.mockRejectedValue(
      new CommandError({ code: ERROR_CODE.TEAM_TOO_LARGE, message: "x", retryable: false }),
    );
    render(<AgentTeamPage />);
    fireEvent.click(screen.getByRole("tab", { name: "agentTeam.tab.teams" }));
    fireEvent.click(screen.getByRole("button", { name: new RegExp(TEAM.name) }));
    fireEvent.click(screen.getByRole("checkbox"));

    expect(await screen.findByText("agentTeam.error.tooLarge")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("办公室场景里每个成员一张工位，点工位打开成员详情", () => {
    seedOffice();
    render(<AgentTeamPage />);
    const scene = within(screen.getByRole("group", { name: "agentTeam.office.scene" }));
    fireEvent.click(scene.getByRole("button", { name: new RegExp(`^${WRITER.name}`) }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("群聊里输入 @ 弹出成员列表", () => {
    seedOffice();
    render(<AgentTeamPage />);
    const input = screen.getByRole("textbox", { name: "agentTeam.chat.placeholder" });
    fireEvent.change(input, { target: { value: "@写", selectionStart: 2 } });
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: new RegExp(WRITER.name) })).toBeInTheDocument();
  });

  it("已离开这次运行的成员不能被 @", () => {
    const conversation = {
      id: "c",
      teamId: TEAM.id,
      title: "",
      updatedAt: "",
      messages: [],
      members: [
        { roleId: LEAD.id, state: MEMBER_STATE.IDLE, queue: [] },
        { roleId: WRITER.id, state: MEMBER_STATE.DISMISSED, queue: [] },
      ],
    };
    expect(mentionTargets(conversation, [LEAD, WRITER]).map((role) => role.id)).toEqual([LEAD.id]);
  });

  it("从团队进办公室时新开一条隐藏对话并绑到团队，工位来自团队定义", async () => {
    echoHost();
    render(<AgentTeamPage />);
    fireEvent.click(screen.getByRole("tab", { name: "agentTeam.tab.teams" }));
    fireEvent.click(screen.getByRole("button", { name: new RegExp(TEAM.name) }));
    fireEvent.click(screen.getByRole("button", { name: "agentTeam.teams.openOffice" }));

    await waitFor(() => expect(useOfficeStore.getState().offices).toHaveLength(1));
    const [, created] = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.THREAD_CREATE)!;
    expect(created).toMatchObject({ hidden: true });
    expect(created.id).toMatch(/^office-/);
    expect(invokeCmd).toHaveBeenCalledWith(
      CMD.TEAM_CONVERSATION_BIND,
      expect.objectContaining({ threadId: created.id, teamId: TEAM.id }),
    );
    const scene = within(screen.getByRole("group", { name: "agentTeam.office.scene" }));
    expect(scene.getByRole("button", { name: new RegExp(`^${WRITER.name}`) })).toBeInTheDocument();
  });

  it("右键删除真实办公室：确认后删对话再解绑，列表里去掉", async () => {
    invokeCmd.mockResolvedValue(null);
    useChatStore.setState({ ensureThreadHydrated: () => Promise.resolve() });
    useOfficeStore.setState({
      offices: [
        {
          threadId: "office-1",
          teamId: TEAM.id,
          title: "旧任务",
          createdAt: 1,
          updatedAt: 1,
          workspaceUuid: null,
        },
      ],
    });
    render(<AgentTeamPage />);
    fireEvent.contextMenu(screen.getByRole("button", { name: /旧任务/ }), {
      clientX: 10,
      clientY: 10,
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "agentTeam.conv.delete" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "agentTeam.common.delete" }),
    );

    await waitFor(() => expect(useOfficeStore.getState().offices).toHaveLength(0));
    const order = invokeCmd.mock.calls.map(([cmd]) => cmd);
    expect(order.indexOf(CMD.THREAD_DELETE)).toBeLessThan(
      order.indexOf(CMD.TEAM_CONVERSATION_UNBIND),
    );
  });

  it("团队在忙时右键菜单的删除置灰", () => {
    useChatStore.setState({
      ensureThreadHydrated: () => Promise.resolve(),
      streamingByThread: { "office-1": { turnId: "a1", streamId: "s1" } },
    });
    useOfficeStore.setState({
      offices: [
        {
          threadId: "office-1",
          teamId: TEAM.id,
          title: "旧任务",
          createdAt: 1,
          updatedAt: 1,
          workspaceUuid: null,
        },
      ],
    });
    render(<AgentTeamPage />);
    fireEvent.contextMenu(screen.getByRole("button", { name: /旧任务/ }), {
      clientX: 10,
      clientY: 10,
    });
    expect(screen.getByRole("menuitem", { name: "agentTeam.conv.deleteBusy" })).toBeDisabled();
    useChatStore.setState({ streamingByThread: {} });
  });

  it("添加预设团队：同名团队置灰，同名角色复用，其余角色新建后建团队", async () => {
    const architect = testRole("my-architect", "架构师");
    seedLibrary([LEAD, WRITER, architect], [TEAM, testTeam("g", LEAD.id, [WRITER.id])]);
    useTeamLibraryStore.setState((state) => ({
      teams: state.teams.map((team) =>
        team.id === "g" ? { ...team, name: "平面设计团队" } : team,
      ),
    }));
    let next = 0;
    invokeCmd.mockImplementation((cmd: string, args: Record<string, unknown>) => {
      if (cmd === CMD.TEAM_ROLE_SAVE) {
        const role = args.role as Record<string, unknown>;
        next += 1;
        return Promise.resolve({ ...role, id: `new-${next}`, createdAt: 1, updatedAt: 1 });
      }
      if (cmd === CMD.TEAM_SAVE) {
        const team = args.team as Record<string, unknown>;
        return Promise.resolve({
          ...team,
          id: `team-${String(team.name)}`,
          createdAt: 1,
          updatedAt: 1,
        });
      }
      return Promise.reject(new Error(cmd));
    });
    render(<AgentTeamPage />);
    fireEvent.click(screen.getByRole("tab", { name: "agentTeam.tab.teams" }));
    fireEvent.click(screen.getByRole("button", { name: "agentTeam.presets.open" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("checkbox", { name: /平面设计团队/ })).toBeDisabled();
    expect(dialog.getByRole("checkbox", { name: /代码团队/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(dialog.getByRole("checkbox", { name: /产品设计团队/ }));
    fireEvent.click(dialog.getByRole("button", { name: "agentTeam.presets.add" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const savedRoles = invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.TEAM_ROLE_SAVE);
    expect(savedRoles).toHaveLength(4);
    expect(savedRoles.every(([, args]) => args.role.model === null)).toBe(true);
    const [, teamArgs] = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.TEAM_SAVE)!;
    expect(teamArgs.team).toMatchObject({ id: null, name: "代码团队", leadRoleId: "new-1" });
    expect(teamArgs.team.memberRoleIds).toEqual([architect.id, "new-2", "new-3", "new-4"]);
    expect(useTeamLibraryStore.getState().teams.map((team) => team.name)).toContain("代码团队");
  });

  it("真实办公室里只 @ 一个成员时，这句话直接交给它", () => {
    const sendMessage = vi.fn();
    useChatStore.setState({ sendMessage, ensureThreadHydrated: () => Promise.resolve() });
    useOfficeStore.setState({
      offices: [
        {
          threadId: "office-1",
          teamId: TEAM.id,
          title: "x",
          createdAt: 1,
          updatedAt: 1,
          workspaceUuid: null,
        },
      ],
    });
    render(<AgentTeamPage />);
    const input = screen.getByRole("textbox", { name: "agentTeam.chat.placeholder" });
    const text = `@${WRITER.name} 写一段`;
    fireEvent.change(input, { target: { value: text, selectionStart: text.length } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: "office-1",
        content: text,
        team: { directMemberIds: [WRITER.id] },
      }),
    );
  });
});
