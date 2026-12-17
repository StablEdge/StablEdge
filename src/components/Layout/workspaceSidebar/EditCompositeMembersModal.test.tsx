import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import type {
  CompositeMemberInfo,
  CompositeMemberInput,
  WorkspaceInfo,
} from "../../../generated/commands";
import { EditCompositeMembersModal } from "./EditCompositeMembersModal";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "sidebar.closeAria": "关闭",
        "sidebar.cancel": "取消",
        "sidebar.compositeMembers": "成员项目",
        "sidebar.compositeRolePlaceholder": "职责",
        "sidebar.compositeEditTitle": "编辑成员",
        "sidebar.compositeSaveMembers": "保存成员",
        "sidebar.compositeSavingMembers": "保存中",
        "sidebar.compositeAddNewProject": "新建项目并加入本组",
      })[key] ?? key,
  }),
}));

vi.mock("./NewProjectModal", () => ({
  NewProjectModal: ({
    sources,
    onConfirmLocal,
  }: {
    sources: readonly string[];
    onConfirmLocal: (path: string, name: string) => void;
  }) => (
    <button
      type="button"
      data-testid="new-project-modal"
      data-sources={sources.join(",")}
      onClick={() => onConfirmLocal("/new", "新项目")}
    >
      新建
    </button>
  ),
}));

function workspace(uuid: string, name: string): WorkspaceInfo {
  return {
    uuid,
    name,
    path: `/${uuid}`,
    kind: "local",
    ssh_profile_id: null,
    created_at: "1",
    last_opened_at: "1",
    is_pinned: false,
    availability: "available",
    archived_at: null,
  };
}

function member(uuid: string, name: string, role = ""): CompositeMemberInfo {
  return {
    workspace_uuid: uuid,
    name,
    path: `/${uuid}`,
    kind: "local",
    ssh_profile_id: null,
    role_description: role,
  };
}

const WORKSPACES = [workspace("web", "前端"), workspace("api", "后端"), workspace("gw", "网关")];

const registerLocal = vi.fn(async () => workspace("new", "新项目"));

function renderModal(
  onConfirm = vi.fn(),
  members = [member("web", "前端"), member("api", "后端")],
) {
  render(
    <EditCompositeMembersModal
      groupName="支付联调"
      workspaces={WORKSPACES}
      members={members}
      saving={false}
      onRegisterLocal={registerLocal}
      onRegisterRemote={vi.fn(async () => workspace("new-ssh", "新远程项目"))}
      onConfirm={onConfirm}
      onCancel={vi.fn()}
    />,
  );
  return onConfirm;
}

describe("EditCompositeMembersModal", () => {
  it("现有成员默认勾选，职责带出原值", () => {
    renderModal(vi.fn(), [member("web", "前端", "页面"), member("api", "后端")]);

    expect((screen.getByLabelText(/前端/) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText(/网关/) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByDisplayValue("页面")).toBeTruthy();
  });

  it("加一个成员后提交，原成员顺序不变、新成员排在末尾", () => {
    const onConfirm = renderModal();

    fireEvent.click(screen.getByLabelText(/网关/));
    fireEvent.click(screen.getByRole("button", { name: "保存成员" }));

    expect(onConfirm.mock.calls[0][0].map((m: CompositeMemberInput) => m.workspace_uuid)).toEqual([
      "web",
      "api",
      "gw",
    ]);
  });

  it("能就地新建项目：登记后自动勾选，不必关掉弹窗去侧栏建", async () => {
    const onConfirm = vi.fn();
    function Harness() {
      const [workspaces, setWorkspaces] = useState(WORKSPACES);
      return (
        <EditCompositeMembersModal
          groupName="支付联调"
          workspaces={workspaces}
          members={[member("web", "前端"), member("api", "后端")]}
          saving={false}
          onRegisterLocal={async (_path, name) => {
            const created = workspace("new", name);
            setWorkspaces((previous) => [...previous, created]);
            return created;
          }}
          onRegisterRemote={vi.fn(async () => workspace("new-ssh", "新远程项目"))}
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
      );
    }
    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: "新建项目并加入本组" }));
    // 联调组不能套联调组，所以这里只给本地 / SSH 两种来源。
    expect(screen.getByTestId("new-project-modal").dataset.sources).toBe("local,remote");

    fireEvent.click(screen.getByTestId("new-project-modal"));
    await waitFor(() => expect(screen.getByLabelText(/新项目/)).toBeTruthy());
    expect((screen.getByLabelText(/新项目/) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByTestId("new-project-modal")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "保存成员" }));
    expect(onConfirm.mock.calls[0][0].map((m: CompositeMemberInput) => m.workspace_uuid)).toEqual([
      "web",
      "api",
      "new",
    ]);
  });

  it("成员数掉到下限以下时不能保存", () => {
    const onConfirm = renderModal();

    fireEvent.click(screen.getByLabelText(/后端/));
    const save = screen.getByRole("button", { name: "保存成员" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.click(save);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
