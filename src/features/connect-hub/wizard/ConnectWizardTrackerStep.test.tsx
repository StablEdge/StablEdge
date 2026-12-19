import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CMD } from "../../../platform/commands";
import { initI18n } from "../../../i18n";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn(), mac: false }));
vi.mock("../../../platform/os", () => ({ isMacOS: () => mocks.mac }));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../../../platform/accountScope", () => ({
  requireAccountScopeToken: () => "scope-token",
  currentAccountScopeGeneration: () => 1,
  isCurrentAccountScopeGeneration: () => true,
}));

import { useIssueSyncStore } from "../../issues/sync/issueSyncStore";
import { feishuInfo, githubInfo } from "../../issues/sync/issueSyncTestFixtures";
import { trackerSyncInfo } from "./connectWizardStatus";
import { ConnectWizardTrackerStep } from "./ConnectWizardTrackerStep";

const SECRET_FIELD = "issue-sync-field-feishu_project-plugin_secret";
const SAVE_BUTTON = "issue-sync-credentials-save-feishu_project";
const CONNECTED_LINE = "connect-wizard-tracker-connected";

describe("任务平台在任务同步里的状态", () => {
  it("飞书项目取任务同步里的那一条；当前版本不提供、没读到、没接进任务同步的都没有", () => {
    const feishu = feishuInfo();
    expect(trackerSyncInfo("feishu_project", [githubInfo(), feishu])).toBe(feishu);
    expect(trackerSyncInfo("feishu_project", [feishuInfo({ available: false })])).toBeNull();
    expect(trackerSyncInfo("feishu_project", [githubInfo()])).toBeNull();
    expect(trackerSyncInfo("linear", [githubInfo(), feishu])).toBeNull();
    // GitHub 是代码托管平台，凭据不走这张表单。
    expect(trackerSyncInfo("github", [githubInfo()])).toBeNull();
  });
});

describe("ConnectWizardTrackerStep", () => {
  beforeEach(() => {
    mocks.invokeCmd.mockReset();
    mocks.mac = false;
    useIssueSyncStore.setState(useIssueSyncStore.getInitialState(), true);
  });

  it("任务同步里读不到这个平台：只给一句说明，不出表单", () => {
    render(
      <ConnectWizardTrackerStep
        platform="feishu_project"
        info={null}
        saved={false}
        onSaved={() => undefined}
      />,
    );
    expect(screen.getByTestId("connect-wizard-tracker")).toBeTruthy();
    expect(screen.queryByTestId(SECRET_FIELD)).toBeNull();
    expect(screen.queryByTestId(CONNECTED_LINE)).toBeNull();
  });

  it("还没存过凭据：出任务同步的凭据表单，存下后告诉向导", async () => {
    const stored = feishuInfo({ binding: null });
    mocks.invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === CMD.ISSUE_SYNC_PLATFORMS ? [stored] : null,
    );
    const onSaved = vi.fn();
    render(
      <ConnectWizardTrackerStep
        platform="feishu_project"
        info={feishuInfo({ storedFields: [], binding: null })}
        saved={false}
        onSaved={onSaved}
      />,
    );
    expect(screen.queryByTestId(CONNECTED_LINE)).toBeNull();
    fireEvent.change(screen.getByTestId(SECRET_FIELD), { target: { value: "s3cret" } });
    fireEvent.click(screen.getByTestId(SAVE_BUTTON));

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_SYNC_CREDENTIALS_SAVE, {
      platform: "feishu_project",
      fields: { plugin_secret: "s3cret" },
      scopeToken: "scope-token",
    });
  });

  it("保存失败：不告诉向导已存下", async () => {
    mocks.invokeCmd.mockRejectedValue(new Error("keyring"));
    const onSaved = vi.fn();
    render(
      <ConnectWizardTrackerStep
        platform="feishu_project"
        info={feishuInfo({ storedFields: [], binding: null })}
        saved={false}
        onSaved={onSaved}
      />,
    );
    fireEvent.change(screen.getByTestId(SECRET_FIELD), { target: { value: "s3cret" } });
    fireEvent.click(screen.getByTestId(SAVE_BUTTON));

    await waitFor(() => expect(mocks.invokeCmd).toHaveBeenCalled());
    await waitFor(() =>
      expect((screen.getByTestId(SECRET_FIELD) as HTMLInputElement).value).toBe(""),
    );
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("凭据已齐：标出来，并区分是这一次存的还是早先存的", () => {
    const { rerender } = render(
      <ConnectWizardTrackerStep
        platform="feishu_project"
        info={feishuInfo()}
        saved={false}
        onSaved={() => undefined}
      />,
    );
    expect(screen.getByTestId(CONNECTED_LINE).getAttribute("data-state")).toBe("connected");
    // 已存过的也留着表单：可以在这里更换。
    expect(screen.getByTestId(SECRET_FIELD)).toBeTruthy();

    rerender(
      <ConnectWizardTrackerStep
        platform="feishu_project"
        info={feishuInfo()}
        saved
        onSaved={() => undefined}
      />,
    );
    expect(screen.getByTestId(CONNECTED_LINE).getAttribute("data-state")).toBe("saved");
  });

  it("开头说明按平台取：macOS 说钥匙串（`feishu_projectMac`），其它平台原文", async () => {
    await initI18n("zh-CN");
    const props = {
      platform: "feishu_project" as const,
      info: feishuInfo({ storedFields: [], binding: null }),
      saved: false,
      onSaved: () => undefined,
    };
    const { unmount } = render(<ConnectWizardTrackerStep {...props} />);
    expect(screen.getByTestId("connect-wizard-tracker").textContent).toContain("系统凭据管理器");
    unmount();

    mocks.mac = true;
    render(<ConnectWizardTrackerStep {...props} />);
    const intro = screen.getByTestId("connect-wizard-tracker").textContent ?? "";
    expect(intro).toContain("系统钥匙串");
    expect(intro).not.toContain("凭据管理器");
  });

  it("只存了一部分字段不算已连接", () => {
    render(
      <ConnectWizardTrackerStep
        platform="feishu_project"
        info={feishuInfo({ storedFields: ["plugin_id"], binding: null })}
        saved={false}
        onSaved={() => undefined}
      />,
    );
    expect(screen.queryByTestId(CONNECTED_LINE)).toBeNull();
  });
});
