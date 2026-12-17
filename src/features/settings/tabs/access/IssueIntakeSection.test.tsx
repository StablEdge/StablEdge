import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CMD } from "../../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
const emitUiEvent = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../../platform/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/emit")>()),
  emitUiEvent,
}));

const NOT_SELECTED = "ISSUE_INTAKE_FEISHU_NOT_MIGRATED";
const FORGE_MISSING = "ISSUE_INTAKE_FORGE_ACCOUNT_MISSING";
const FORGE_UNVERIFIED = "ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED";
const SAVE = /issueIntake\.save$|保存接单设置/;
const OPEN_FORGE = /issueIntake\.openForge|去连接代码托管账号/;

import { useConnectWizardStore } from "../../../connect-hub/wizard/connectWizardStore";
import { useForgeStore } from "../../../git-actions/forgeStore";
import { useIntakeStore } from "../../../issues/intake/intakeStore";
import { intakeView } from "../../../issues/intake/intakeTestFixtures";
import { IssueIntakeSection } from "./IssueIntakeSection";

const GITHUB_ACCOUNT = { platform: "github", host: "github.com", key: "github/github.com/me" };
const FORGE = { kind: "forge", login: "me-login", forgeTokenMissing: false } as const;
const TOKEN_MISSING = { kind: "none", login: null, forgeTokenMissing: true } as const;
const NONE = { kind: "none", login: null, forgeTokenMissing: false } as const;
const UNKNOWN = { kind: "unknown", login: null, forgeTokenMissing: false } as const;

interface Host {
  view?: ReturnType<typeof intakeView>;
  check?: unknown;
  /** 代码托管账号列表；`Error` 表示读取失败。 */
  accounts?: unknown[] | Error;
}

function hostWith(view = intakeView(), extra: Omit<Host, "view"> = {}) {
  const check = extra.check ?? {
    ok: false,
    missingScopes: ["im:message.group_msg"],
    message: null,
    identity: null,
    problems: [{ code: NOT_SELECTED, target: null, detail: null }],
  };
  invokeCmd.mockImplementation(async (cmd: string, args?: { settings?: unknown }) => {
    if (cmd === CMD.ISSUE_INTAKE_SETTINGS_GET) return view;
    if (cmd === CMD.ISSUE_INTAKE_SETTINGS_SAVE) return { ...view, settings: args?.settings };
    if (cmd === CMD.ISSUE_INTAKE_CHECK) return check;
    if (cmd === CMD.FORGE_ACCOUNTS_LIST) {
      if (extra.accounts instanceof Error) throw extra.accounts;
      return extra.accounts ?? [GITHUB_ACCOUNT];
    }
    if (cmd === CMD.CHANNEL_CONFIG_GET) {
      return { enabled: true, accounts: [{ provider: "lark", account_id: "cli_app" }] };
    }
    return null;
  });
}

const githubCheck = () =>
  screen.getByTestId("intake-check-github").querySelector("button") as HTMLButtonElement;
const calls = (name: string) => invokeCmd.mock.calls.filter(([cmd]) => cmd === name);
const REPOS = /^(仓库|issueIntake\.repos)$/;
const ALLOWLIST = /^(白名单|issueIntake\.allowlist)$/;
/** 名单是逐条列表（ListEditor）：按条目文字找，不和下方「仓库公开 / 私有」里的同名文字混。 */
const hasEntry = (text: string) =>
  screen.queryAllByTestId("list-editor-item").some((item) => item.textContent === text);
const findEntry = (text: string) =>
  waitFor(() => {
    const item = screen
      .queryAllByTestId("list-editor-item")
      .find((entry) => entry.textContent === text);
    if (!item) throw new Error(`no list entry ${text}`);
    return item;
  });
/** 在名单顶部的输入框里填一条并按 Enter。 */
const addEntry = (label: RegExp, text: string) => {
  const box = screen.getByRole("textbox", { name: label });
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: "Enter" });
};

describe("IssueIntakeSection", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    emitUiEvent.mockClear();
    useConnectWizardStore.setState({ request: null });
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
    useForgeStore.setState({ accounts: [], accountsLoaded: false, accountsError: null });
  });

  it("personal edition: GitHub and Feishu (Q160), no team assignment, saves edited lists", async () => {
    hostWith();
    render(<IssueIntakeSection />);
    expect(await findEntry("github:octocat")).toBeTruthy();
    expect(screen.queryByText(/issueIntake\.personalOnlyGithub|个人版只支持/)).toBeNull();
    expect(screen.getByTestId("intake-feishu-account-guide")).toBeTruthy();
    expect(screen.queryByText(/issueIntake\.teamDesc|团队成员在团队里/)).toBeNull();
    addEntry(REPOS, "acme/api");
    fireEvent.click(screen.getByRole("button", { name: /issueIntake\.save$|保存准入设置/ }));
    await waitFor(() =>
      expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_INTAKE_SETTINGS_SAVE)).toBe(
        true,
      ),
    );
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_INTAKE_SETTINGS_SAVE);
    expect(call?.[1]).toMatchObject({
      settings: { github: { repos: ["acme/app", "acme/api"], login: "me-login" } },
    });
  });

  // X2 保存条暂不接入本节（Q308/Q301 的保存按钮 + 状态行 + forge 提示优先），断言按页内保存按钮写。
  it("X2 未接入：用页内保存按钮，没有保存条也不拦离开，点保存写入并显示已保存", async () => {
    hostWith();
    render(<IssueIntakeSection />);
    expect(await findEntry("acme/app")).toBeTruthy();
    expect(screen.queryByTestId("intake-save-bar")).toBeNull();
    const save = screen.getByRole("button", { name: SAVE });
    expect(save).toBeEnabled();

    addEntry(REPOS, "acme/api");
    expect(screen.queryByText(/page\.unsaved|有未保存的修改/)).toBeNull();
    expect(screen.queryByRole("button", { name: /page\.undo|撤销/ })).toBeNull();
    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(false);

    fireEvent.click(save);
    await waitFor(() => expect(calls(CMD.ISSUE_INTAKE_SETTINGS_SAVE)).toHaveLength(1));
    expect(calls(CMD.ISSUE_INTAKE_SETTINGS_SAVE)[0]?.[1]).toMatchObject({
      settings: { github: { repos: ["acme/app", "acme/api"] } },
    });
    expect(await screen.findByText(/issueIntake\.saved|已保存/)).toBeTruthy();
  });

  it("team edition: guides to pick a remote-control Feishu account until one is selected", async () => {
    hostWith(intakeView({ teamEdition: true }));
    render(<IssueIntakeSection />);
    expect(await screen.findByTestId("intake-feishu-account-guide")).toBeTruthy();
    expect(screen.getByText(/issueIntake\.feishuAccountGuide|远端控制/)).toBeTruthy();
    expect(screen.queryByText(/迁移|migrat/i)).toBeNull();
    expect(document.querySelector("input[type=password]")).toBeNull();
    // 团队指派开关 0.4.6 已删，团队版也不再显示。
    expect(screen.queryByText(/issueIntake\.teamDesc|团队成员在团队里/)).toBeNull();
    const feishuCheck = screen.getByTestId("intake-check-feishu");
    fireEvent.click(feishuCheck.querySelector("button") as HTMLButtonElement);
    await waitFor(() =>
      expect(useIntakeStore.getState().checks.feishu?.problems?.[0]?.code).toBe(NOT_SELECTED),
    );
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_INTAKE_CHECK);
    expect(call?.[1]).toMatchObject({ source: "feishu" });
  });

  it("feishu check lists every named channel problem instead of a blank failure line", async () => {
    const PEER = "ISSUE_INTAKE_CHANNEL_PEER_NOT_ALLOWED";
    const BOT = "ISSUE_INTAKE_FEISHU_BOT_NOT_IN_CHAT";
    hostWith(intakeView({ teamEdition: true }), {
      check: {
        ok: false,
        missingScopes: [],
        message: null,
        identity: "cli_app",
        problems: [
          { code: PEER, target: "oc_123", detail: null },
          { code: BOT, target: "oc_456", detail: "BOT_NOT_IN_CHAT" },
        ],
      },
    });
    render(<IssueIntakeSection />);
    const feishuCheck = await screen.findByTestId("intake-check-feishu");
    fireEvent.click(feishuCheck.querySelector("button") as HTMLButtonElement);
    const peer = await screen.findByTestId(`intake-check-problem-${PEER}`);
    // 没加载语言包时显示码本身（defaultValue），加载了就是带群 ID 的文案；永远不是空白。
    expect(peer.textContent).toMatch(new RegExp(`oc_123|^${PEER}$`));
    expect(screen.getByTestId(`intake-check-problem-${BOT}`).textContent).toMatch(
      new RegExp(`oc_456|^${BOT}$`),
    );
    expect(screen.queryByText(/^连接未通过：$/)).toBeNull();
    expect(screen.getByText(/issueIntake\.checkFailedBelow|原因如下/)).toBeTruthy();
  });

  it("D10：GitHub 令牌只读显示，没填时说明去「任务同步」填，不链到代码托管账号", async () => {
    hostWith({ ...intakeView(), githubWritebackCredential: NONE });
    render(<IssueIntakeSection />);
    expect(
      await screen.findByText(/issueIntake\.githubCredentialMissing|请到「代码托管账号」连接/),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /forgeManage|代码托管账号/ })).toBeNull();
    expect(document.querySelector("input[type=password]")).toBeNull();
  });

  it("Q300: checking with unsaved edits keeps the edits and hints to save first", async () => {
    const base = intakeView();
    const remembered = {
      ...base,
      settings: { ...base.settings, github: { ...base.settings.github, login: "new-login" } },
    };
    hostWith(base, { check: { ok: true, missingScopes: [], identity: "new-login", problems: [] } });
    render(<IssueIntakeSection />);
    await findEntry("acme/app");
    expect(screen.queryByTestId("intake-check-dirty-github")).toBeNull();
    addEntry(REPOS, "acme/api");
    addEntry(ALLOWLIST, "github:hubot");
    expect(screen.getByTestId("intake-check-dirty-github")).toBeTruthy();
    // 宿主校验通过后记下了新 login，重读到的是已保存的设置。
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_INTAKE_SETTINGS_GET) return remembered;
      if (cmd === CMD.ISSUE_INTAKE_CHECK) {
        return { ok: true, missingScopes: [], identity: "new-login", problems: [] };
      }
      return null;
    });
    fireEvent.click(githubCheck());
    expect(await screen.findByText("new-login")).toBeTruthy();
    // 改了没保存的内容仍在，提示仍在。
    expect(hasEntry("acme/api")).toBe(true);
    expect(hasEntry("github:hubot")).toBe(true);
    expect(screen.getByTestId("intake-check-dirty-github")).toBeTruthy();
    // store 里只合并了 login，其余设置不动。
    const stored = useIntakeStore.getState().view?.settings;
    expect(stored?.github).toEqual({ enabled: true, login: "new-login", repos: ["acme/app"] });
    expect(stored?.allowlist).toEqual(["github:octocat"]);
  });

  it("Q300: without unsaved edits the form follows the reloaded settings and shows no hint", async () => {
    hostWith();
    render(<IssueIntakeSection />);
    await findEntry("acme/app");
    act(() =>
      useIntakeStore.setState({
        view: intakeView({
          settings: {
            ...intakeView().settings,
            github: { enabled: true, login: "me-login", repos: ["acme/other"] },
          },
        }),
      }),
    );
    expect(await findEntry("acme/other")).toBeTruthy();
    expect(screen.queryByTestId("intake-check-dirty-github")).toBeNull();
  });

  it("Q301: check shows forge account problems with a link to the forge settings", async () => {
    hostWith(intakeView(), {
      check: {
        ok: true,
        missingScopes: [],
        identity: "me-login",
        problems: [
          { code: FORGE_MISSING, target: "github.com", detail: "FORGE_ACCOUNT_REQUIRED" },
          { code: FORGE_UNVERIFIED, target: "github.com", detail: "FORGE_NETWORK" },
        ],
      },
    });
    render(<IssueIntakeSection />);
    await findEntry("acme/app");
    fireEvent.click(githubCheck());
    expect(await screen.findByTestId(`intake-check-problem-${FORGE_MISSING}`)).toBeTruthy();
    expect(screen.getByTestId(`intake-check-problem-${FORGE_UNVERIFIED}`)).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: OPEN_FORGE })[0] as HTMLElement);
    // 就地打开连接向导（按「派任务进来」开），不再跳去别的设置页。
    const request = useConnectWizardStore.getState().request;
    expect([request?.platform, request?.capability]).toEqual(["github", "issue_intake"]);
  });

  it("Q301: saving with GitHub on and no usable GitHub credential hints but still saves", async () => {
    hostWith(intakeView({ githubWritebackCredential: NONE }));
    render(<IssueIntakeSection />);
    await findEntry("acme/app");
    expect(githubCheck()).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: SAVE }));
    expect(await screen.findByTestId("intake-forge-missing")).toBeTruthy();
    expect(calls(CMD.ISSUE_INTAKE_SETTINGS_SAVE)).toHaveLength(1);
    // A3 起会读账号列表（只用来列可选账号）；凭据仍以宿主算出的来源为准：列表里有 github.com 账号，上面照样提示。
    await waitFor(() => expect(useForgeStore.getState().accounts).toEqual([GITHUB_ACCOUNT]));
  });

  it("Q301: no hint when the credential is forge or unknown, or GitHub is off", async () => {
    for (const githubWritebackCredential of [FORGE, UNKNOWN]) {
      invokeCmd.mockReset();
      useIntakeStore.setState(useIntakeStore.getInitialState(), true);
      hostWith(intakeView({ githubWritebackCredential }), { accounts: [] });
      const { unmount } = render(<IssueIntakeSection />);
      await findEntry("acme/app");
      fireEvent.click(screen.getByRole("button", { name: SAVE }));
      await waitFor(() => expect(calls(CMD.ISSUE_INTAKE_SETTINGS_SAVE)).toHaveLength(1));
      expect(await screen.findByText(/issueIntake\.saved|已保存/)).toBeTruthy();
      expect(screen.queryByTestId("intake-forge-missing")).toBeNull();
      unmount();
    }

    invokeCmd.mockReset();
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
    const off = intakeView({ githubWritebackCredential: NONE });
    hostWith({
      ...off,
      settings: { ...off.settings, github: { ...off.settings.github, enabled: false } },
    });
    render(<IssueIntakeSection />);
    await findEntry("acme/app");
    fireEvent.click(screen.getByRole("button", { name: SAVE }));
    await waitFor(() => expect(calls(CMD.ISSUE_INTAKE_SETTINGS_SAVE)).toHaveLength(1));
    // 读了账号列表（A3）也不参与判断：上面列表为空、宿主说有凭据，不提示；这里列表有账号、GitHub 关着，也不提示。
    await waitFor(() => expect(calls(CMD.FORGE_ACCOUNTS_LIST)).not.toHaveLength(0));
    expect(screen.queryByTestId("intake-forge-missing")).toBeNull();
  });

  it("shows which GitHub credential the host actually uses", async () => {
    // 最后一项：校验按钮能不能点。账号还在、令牌没了时没有可用凭据（不再回退到旧同步令牌），不能校验。
    const cases = [
      [FORGE, /issueIntake\.credentialForge|使用代码托管账号 me-login/, true],
      [TOKEN_MISSING, /issueIntake\.credentialForgeTokenMissing|代码托管账号的令牌缺失/, false],
      [UNKNOWN, /issueIntake\.credentialUnknown|暂时读不到凭据状态/, true],
    ] as const;
    for (const [githubWritebackCredential, label, canCheck] of cases) {
      invokeCmd.mockReset();
      useIntakeStore.setState(useIntakeStore.getInitialState(), true);
      hostWith(intakeView({ githubWritebackCredential }));
      const { unmount } = render(<IssueIntakeSection />);
      expect(await screen.findByText(label)).toBeTruthy();
      expect(githubCheck().disabled).toBe(!canCheck);
      unmount();
    }
  });

  it("team edition: the guide disappears once a Feishu account is selected", async () => {
    const base = intakeView({ teamEdition: true });
    hostWith({
      ...base,
      settings: { ...base.settings, feishu: { ...base.settings.feishu, accountId: "cli_app" } },
    });
    render(<IssueIntakeSection />);
    expect(await screen.findByTestId("intake-check-feishu")).toBeTruthy();
    expect(screen.queryByTestId("intake-feishu-account-guide")).toBeNull();
  });
});
