import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { NewTerminalMenu } from "../../features/terminal-workspace/NewTerminalMenu";

describe("NewTerminalMenu", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      state: {
        mode: "workspace",
        projects_home: "D:/projects",
        projects_home_configured: true,
        projects_home_availability: "available",
        active_workspace: {
          uuid: "composite-1",
          path: "",
          name: "联调",
          created_at: "",
          last_opened_at: "",
          is_pinned: false,
          kind: "composite",
          ssh_profile_id: null,
          availability: "unknown",
          archived_at: null,
        },
        workspaces: [],
      },
      compositeMembers: {
        "composite-1": [
          {
            workspace_uuid: "frontend",
            name: "前端",
            path: "D:/frontend",
            kind: "local",
            ssh_profile_id: null,
            role_description: "",
          },
          {
            workspace_uuid: "backend",
            name: "后端",
            path: "/srv/backend",
            kind: "ssh",
            ssh_profile_id: "server",
            role_description: "",
          },
        ],
      },
      loadCompositeMembers: vi.fn().mockResolvedValue(undefined),
    });
  });

  it("shows only project choices for a composite workspace", () => {
    const onCreate = vi.fn();
    render(<NewTerminalMenu onCreate={onCreate} />);
    fireEvent.click(
      screen.getByRole("button", { name: /browser\.newTerminal|new terminal|新建终端/i }),
    );
    expect(
      screen.queryByRole("menuitem", { name: /browser\.newTerminal|new terminal|新建终端/i }),
    ).toBeNull();
    expect(screen.getAllByRole("menuitem")).toHaveLength(2);
    fireEvent.click(screen.getByRole("menuitem", { name: "后端" }));
    expect(onCreate).toHaveBeenCalledWith("backend");
  });

  it("preloads composite members and keeps the picker open while loading", async () => {
    const loadCompositeMembers = vi.fn().mockResolvedValue(undefined);
    useWorkspaceStore.setState({ compositeMembers: {}, loadCompositeMembers });
    const onCreate = vi.fn();
    render(<NewTerminalMenu onCreate={onCreate} />);
    await waitFor(() => expect(loadCompositeMembers).toHaveBeenCalledWith("composite-1"));
    fireEvent.click(
      screen.getByRole("button", { name: /browser\.newTerminal|new terminal|新建终端/i }),
    );
    expect(screen.getByText("browser.loading")).toBeInTheDocument();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("does not close an open picker when preloaded members arrive", async () => {
    let finishLoad: (() => void) | undefined;
    const loadCompositeMembers = vi.fn(
      (uuid: string) =>
        new Promise<void>((resolve) => {
          finishLoad = () => {
            useWorkspaceStore.setState({
              compositeMembers: {
                [uuid]: [
                  {
                    workspace_uuid: "frontend",
                    name: "前端",
                    path: "D:/frontend",
                    kind: "local",
                    ssh_profile_id: null,
                    role_description: "",
                  },
                ],
              },
            });
            resolve();
          };
        }),
    );
    useWorkspaceStore.setState({ compositeMembers: {}, loadCompositeMembers });
    render(<NewTerminalMenu onCreate={vi.fn()} />);
    await waitFor(() => expect(loadCompositeMembers).toHaveBeenCalled());

    fireEvent.click(
      screen.getByRole("button", { name: /browser\.newTerminal|new terminal|新建终端/i }),
    );
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await act(async () => finishLoad?.());

    expect(await screen.findByRole("menuitem", { name: "前端" })).toBeInTheDocument();
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("creates immediately for a non-composite workspace", async () => {
    useWorkspaceStore.setState((state) => ({
      state: state.state
        ? {
            ...state.state,
            active_workspace: {
              ...state.state.active_workspace!,
              uuid: "local-1",
              name: "普通项目",
              path: "D:/projects/local",
              kind: "local",
            },
          }
        : null,
    }));
    const onCreate = vi.fn();
    render(<NewTerminalMenu onCreate={onCreate} />);

    fireEvent.click(
      screen.getByRole("button", { name: /browser\.newTerminal|new terminal|新建终端/i }),
    );

    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate).toHaveBeenCalledWith();
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("portals the menu and closes it on Escape and outside press", async () => {
    const user = userEvent.setup();
    const { container } = render(<NewTerminalMenu onCreate={vi.fn()} />);
    const trigger = screen.getByRole("button", {
      name: /browser\.newTerminal|new terminal|新建终端/i,
    });

    await user.click(trigger);
    const menu = await screen.findByRole("menu");
    expect(container).not.toContainElement(menu);
    expect(document.body).toContainElement(menu);
    expect(menu.style.position).toBe("fixed");
    await waitFor(() => expect(menu.style.maxHeight).not.toBe(""));

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    });

    await user.click(trigger);
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    await user.click(document.body);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });
});
