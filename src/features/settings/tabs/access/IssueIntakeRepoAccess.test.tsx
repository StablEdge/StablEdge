/** 仓库公开 / 私有切换（Q308）：切换后随设置保存、公开仓库只提示不自动开启、私有仓库「公开」置灰。 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { IntakeConnectionCheck } from "../../../../generated/commands";
import { initI18n } from "../../../../i18n";
import { CMD } from "../../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd,
}));

import { useForgeStore } from "../../../git-actions/forgeStore";
import { useIntakeStore } from "../../../issues/intake/intakeStore";
import { intakeView } from "../../../issues/intake/intakeTestFixtures";
import { IssueIntakeSection } from "./IssueIntakeSection";
import { draftFromSettings, settingsFromDraft } from "./issueIntakeDraft";
import { REPO_ACCESS_PUBLIC } from "./repoAccess";

const REPO = "acme/app";
const PROMPT = "这是公开仓库，要允许外部人员提单吗？";

function hostWith() {
  const view = intakeView();
  invokeCmd.mockImplementation(async (cmd: string, args?: { settings?: unknown }) => {
    if (cmd === CMD.ISSUE_INTAKE_SETTINGS_GET) return view;
    if (cmd === CMD.ISSUE_INTAKE_SETTINGS_SAVE) return { ...view, settings: args?.settings };
    if (cmd === CMD.CHANNEL_CONFIG_GET) return { enabled: true, accounts: [] };
    // Q301：保存时 GitHub 开着会拉代码托管账号列表；不给数组 forgeStore 会把 null 存进 accounts。
    if (cmd === CMD.FORGE_ACCOUNTS_LIST) return [];
    return null;
  });
}

function checkWith(isPrivate: boolean) {
  const result = {
    ok: true,
    missingScopes: [],
    message: null,
    identity: "me-login",
    problems: [],
    repoVisibility: [{ repo: REPO, private: isPrivate }],
  } as IntakeConnectionCheck;
  useIntakeStore.setState({ checks: { github: result } });
}

async function repoRow() {
  return within(await screen.findByTestId(`intake-repo-access-${REPO}`));
}

describe("IssueIntakeRepoAccess", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });
  beforeEach(() => {
    invokeCmd.mockReset();
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
    useForgeStore.setState({ accounts: [], accountsLoaded: false, accountsError: null });
  });

  it("old settings without repoAccess load as private and save nothing public", () => {
    const base = intakeView().settings;
    const draft = draftFromSettings(base);
    expect(draft.repoAccess).toEqual({});
    expect(settingsFromDraft(draft, base).github).toEqual(base.github);
  });

  it("switching to public is saved with the settings", async () => {
    hostWith();
    render(<IssueIntakeSection />);
    const row = await repoRow();
    expect(row.getByRole("radio", { name: "私有" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(row.getByRole("radio", { name: "公开" }));
    expect(row.getByRole("radio", { name: "公开" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /保存接单设置/ }));
    await waitFor(() =>
      expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_INTAKE_SETTINGS_SAVE)).toBe(
        true,
      ),
    );
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_INTAKE_SETTINGS_SAVE);
    expect(call?.[1]).toMatchObject({
      settings: { github: { repoAccess: { [REPO]: REPO_ACCESS_PUBLIC } } },
    });
  });

  it("public on GitHub only prompts, never turns public on by itself", async () => {
    hostWith();
    checkWith(false);
    render(<IssueIntakeSection />);
    const row = await repoRow();
    expect(row.getByText(PROMPT)).toBeTruthy();
    expect(row.getByRole("radio", { name: "私有" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(row.getByRole("radio", { name: "公开" }));
    expect(row.queryByText(PROMPT)).toBeNull();
  });

  it("private on GitHub greys out public", async () => {
    hostWith();
    checkWith(true);
    render(<IssueIntakeSection />);
    const row = await repoRow();
    const publicOption = row.getByRole("radio", { name: "公开" }) as HTMLButtonElement;
    expect(publicOption.disabled).toBe(true);
    expect(row.queryByText(PROMPT)).toBeNull();
  });
});
