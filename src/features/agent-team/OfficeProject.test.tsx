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

import type { TeamConversationInfo, WorkspaceInfo } from "../../generated/commands";
import { useChatStore } from "../../stores/chatStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { AgentTeamPage } from "./AgentTeamPage";
import { LIBRARY_STATUS } from "./constants";
import { useOfficeStore } from "./officeStore";
import { markTeamIntroSeen } from "./teamIntroLayout";
import { seedLibrary, testRole, testTeam } from "./teamTestHost";

const LEAD = testRole("lead", "组长");
const WRITER = testRole("writer", "写手");
const TEAM = testTeam("t1", LEAD.id, [WRITER.id]);

function workspace(uuid: string, name: string): WorkspaceInfo {
  return { uuid, name, path: `/p/${uuid}`, kind: "local" } as WorkspaceInfo;
}

const OFFICE: TeamConversationInfo = {
  threadId: "office-1",
  teamId: TEAM.id,
  title: "海报改版",
  createdAt: 1,
  updatedAt: 1,
  workspaceUuid: "ws-a",
};

const CHANGE = { threadId: "office-1", fromUuid: "ws-a", toUuid: "ws-b", changedAt: 50 };

describe("办公室的项目", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    markTeamIntroSeen();
    seedLibrary([LEAD, WRITER], [TEAM]);
    useOfficeStore.setState({ status: LIBRARY_STATUS.READY, offices: [], changesByThread: {} });
    useChatStore.setState({ ensureThreadHydrated: () => Promise.resolve(), streamingByThread: {} });
    useWorkspaceStore.setState({
      state: {
        workspaces: [workspace("ws-a", "品牌物料"), workspace("ws-b", "官网")],
      } as never,
    });
  });

  it("新建办公室：选团队后选项目，默认不绑定，创建时带上所选项目", async () => {
    invokeCmd.mockImplementation((cmd: string, args: Record<string, unknown>) => {
      if (cmd === CMD.THREAD_CREATE) {
        return Promise.resolve({ id: args.id, title: args.title, created_at: 1, updated_at: 1 });
      }
      if (cmd === CMD.TEAM_CONVERSATION_BIND) {
        return Promise.resolve({ threadId: args.threadId, teamId: args.teamId, createdAt: 1 });
      }
      return Promise.resolve([]);
    });
    render(<AgentTeamPage />);
    fireEvent.click(screen.getByRole("button", { name: /agentTeam.conv.new/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: TEAM.name }));

    expect(screen.getByRole("option", { name: "agentTeam.project.none" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.click(screen.getByRole("option", { name: "官网" }));
    fireEvent.click(screen.getByRole("button", { name: "agentTeam.project.create" }));

    await waitFor(() => expect(useOfficeStore.getState().offices).toHaveLength(1));
    const [, created] = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.THREAD_CREATE)!;
    expect(created).toMatchObject({ hidden: true, workspaceUuid: "ws-b" });
    expect(useOfficeStore.getState().offices[0].workspaceUuid).toBe("ws-b");
  });

  it("「换团队」回到团队列表", () => {
    render(<AgentTeamPage />);
    fireEvent.click(screen.getByRole("button", { name: /agentTeam.conv.new/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: TEAM.name }));
    fireEvent.click(screen.getByRole("button", { name: /agentTeam.project.backToTeams/ }));
    expect(screen.getByRole("menuitem", { name: TEAM.name })).toBeInTheDocument();
  });

  it("开聊后换项目：宿主记下切换，群聊出现分界线", async () => {
    invokeCmd.mockImplementation((cmd: string) => {
      if (cmd === CMD.TEAM_WORKSPACE_CHANGE_LIST) return Promise.resolve([]);
      if (cmd === CMD.TEAM_CONVERSATION_SET_WORKSPACE) return Promise.resolve(CHANGE);
      return Promise.reject(new Error(cmd));
    });
    useOfficeStore.setState({ offices: [OFFICE] });
    render(<AgentTeamPage />);
    fireEvent.click(screen.getByRole("button", { name: /品牌物料/ }));
    fireEvent.click(screen.getByRole("option", { name: "官网" }));

    await waitFor(() => expect(screen.getByText("agentTeam.project.changed")).toBeInTheDocument());
    expect(invokeCmd).toHaveBeenCalledWith(
      CMD.TEAM_CONVERSATION_SET_WORKSPACE,
      expect.objectContaining({ threadId: "office-1", workspaceUuid: "ws-b" }),
    );
    expect(useOfficeStore.getState().offices[0].workspaceUuid).toBe("ws-b");
  });

  it("打开办公室时读出切换记录画分界线", async () => {
    invokeCmd.mockImplementation((cmd: string) =>
      cmd === CMD.TEAM_WORKSPACE_CHANGE_LIST ? Promise.resolve([CHANGE]) : Promise.resolve(null),
    );
    useOfficeStore.setState({ offices: [OFFICE] });
    render(<AgentTeamPage />);
    await waitFor(() => expect(screen.getByText("agentTeam.project.changed")).toBeInTheDocument());
  });

  it("团队在工作时项目标签变灰，不能换", () => {
    invokeCmd.mockResolvedValue([]);
    useChatStore.setState({ streamingByThread: { "office-1": { turnId: "a1", streamId: "s1" } } });
    useOfficeStore.setState({ offices: [OFFICE] });
    render(<AgentTeamPage />);
    const header = within(screen.getByRole("heading", { name: OFFICE.title }).parentElement!);
    expect(header.getByRole("button", { name: /品牌物料/ })).toBeDisabled();
  });
});
