import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CMD } from "../../../platform/commands";
import enPages from "../../../i18n/locales/en-US/pages.json";
import zhPages from "../../../i18n/locales/zh-CN/pages.json";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn() }));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../../../platform/accountScope", () => ({
  requireAccountScopeToken: () => "scope-token",
  currentAccountScopeGeneration: () => 1,
  isCurrentAccountScopeGeneration: () => true,
}));

import { IssueSyncBindingForm } from "./IssueSyncBindingForm";
import { isDevToken, tokenOptions, withTokenOption } from "./issueSyncLogic";
import { useIssueSyncStore } from "./issueSyncStore";
import { FEISHU_TOKEN_OPTION, feishuInfo, githubInfo } from "./issueSyncTestFixtures";

const SPACE = "space_a";
const TYPE_INPUT = "issue-sync-option-feishu_project-work_item_type_key";
const VIRTUAL = { [FEISHU_TOKEN_OPTION.key]: FEISHU_TOKEN_OPTION.onValue };

function serve(spaces: unknown[], types: unknown[]) {
  mocks.invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.ISSUE_SYNC_TARGETS) return spaces;
    if (cmd === CMD.ISSUE_SYNC_WORK_ITEM_TYPES) return types;
    if (cmd === CMD.ISSUE_SYNC_PLATFORMS) return [];
    if (cmd === CMD.ISSUE_SYNC_BINDING_SAVE) return null;
    return null;
  });
}

function callsTo(cmd: string): unknown[] {
  return mocks.invokeCmd.mock.calls.filter(([name]) => name === cmd).map(([, args]) => args);
}

const emptyFeishu = () => feishuInfo({ binding: { target: "", options: {} } });

describe("IssueSyncBindingForm (Feishu Project)", () => {
  beforeEach(() => {
    mocks.invokeCmd.mockReset();
    useIssueSyncStore.setState(useIssueSyncStore.getInitialState(), true);
  });

  it("lists spaces then work item types and saves the chosen type key", async () => {
    serve([{ target: SPACE, label: "空间 A" }], [{ target: "story", label: "需求" }]);
    render(<IssueSyncBindingForm info={emptyFeishu()} />);
    fireEvent.click(screen.getByTestId("issue-sync-target-feishu_project-load"));
    const space = await screen.findByTestId("issue-sync-target-feishu_project-select");
    fireEvent.change(space, { target: { value: SPACE } });
    fireEvent.click(screen.getByTestId(`${TYPE_INPUT}-load`));
    const type = await screen.findByTestId(`${TYPE_INPUT}-select`);
    fireEvent.change(type, { target: { value: "story" } });
    expect(callsTo(CMD.ISSUE_SYNC_TARGETS)[0]).toEqual({
      platform: "feishu_project",
      options: {},
      scopeToken: "scope-token",
    });
    expect(callsTo(CMD.ISSUE_SYNC_WORK_ITEM_TYPES)[0]).toEqual({
      platform: "feishu_project",
      target: SPACE,
      options: {},
      scopeToken: "scope-token",
    });
    fireEvent.click(screen.getByRole("switch", { name: /启用同步|enabled/ }));
    await waitFor(() => expect(callsTo(CMD.ISSUE_SYNC_BINDING_SAVE)).toHaveLength(1));
    expect(callsTo(CMD.ISSUE_SYNC_BINDING_SAVE)[0]).toMatchObject({
      input: { target: SPACE, options: { work_item_type_key: "story" }, enabled: true },
    });
  });

  it("dev token switch is sent when listing and saved as plugin_token_type=virtual", async () => {
    serve([{ target: SPACE, label: "空间 A" }], [{ target: "bug", label: "缺陷" }]);
    render(<IssueSyncBindingForm info={emptyFeishu()} />);
    fireEvent.click(screen.getByRole("switch", { name: /开发调试凭证|devToken/ }));
    fireEvent.click(screen.getByTestId("issue-sync-target-feishu_project-load"));
    fireEvent.change(await screen.findByTestId("issue-sync-target-feishu_project-select"), {
      target: { value: SPACE },
    });
    fireEvent.click(screen.getByTestId(`${TYPE_INPUT}-load`));
    fireEvent.change(await screen.findByTestId(`${TYPE_INPUT}-select`), {
      target: { value: "bug" },
    });
    expect(callsTo(CMD.ISSUE_SYNC_TARGETS)[0]).toMatchObject({ options: VIRTUAL });
    expect(callsTo(CMD.ISSUE_SYNC_WORK_ITEM_TYPES)[0]).toMatchObject({ options: VIRTUAL });
    fireEvent.click(screen.getByRole("switch", { name: /启用同步|enabled/ }));
    await waitFor(() => expect(callsTo(CMD.ISSUE_SYNC_BINDING_SAVE)).toHaveLength(1));
    expect(callsTo(CMD.ISSUE_SYNC_BINDING_SAVE)[0]).toMatchObject({
      input: { options: { work_item_type_key: "bug", ...VIRTUAL } },
    });
  });

  it("empty space list still allows typing the space key by hand", async () => {
    serve([], []);
    render(<IssueSyncBindingForm info={emptyFeishu()} />);
    fireEvent.click(screen.getByTestId("issue-sync-target-feishu_project-load"));
    expect(await screen.findByTestId("issue-sync-target-feishu_project-empty")).toBeTruthy();
    const input = screen.getByTestId("issue-sync-target-feishu_project") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "typed_key" } });
    expect(input.value).toBe("typed_key");
    fireEvent.click(screen.getByTestId(`${TYPE_INPUT}-load`));
    expect(await screen.findByTestId(`${TYPE_INPUT}-empty`)).toBeTruthy();
    expect(callsTo(CMD.ISSUE_SYNC_WORK_ITEM_TYPES)[0]).toMatchObject({ target: "typed_key" });
    expect((screen.getByTestId(TYPE_INPUT) as HTMLInputElement).disabled).toBe(false);
  });

  it("type listing waits for a space and turning the switch off drops the option", async () => {
    serve([], []);
    const info = feishuInfo({
      binding: { target: SPACE, options: { work_item_type_key: "story", ...VIRTUAL } },
    });
    render(<IssueSyncBindingForm info={info} />);
    const devSwitch = screen.getByRole("switch", { name: /开发调试凭证|devToken/ });
    expect(devSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(devSwitch);
    fireEvent.click(screen.getByRole("switch", { name: /启用同步|enabled/ }));
    await waitFor(() => expect(callsTo(CMD.ISSUE_SYNC_BINDING_SAVE)).toHaveLength(1));
    const saved = callsTo(CMD.ISSUE_SYNC_BINDING_SAVE)[0] as { input: { options: object } };
    expect(saved.input.options).toEqual({ work_item_type_key: "story" });

    fireEvent.change(screen.getByTestId("issue-sync-target-feishu_project"), {
      target: { value: " " },
    });
    expect(
      (screen.getByTestId(`${TYPE_INPUT}-load`) as HTMLButtonElement).disabled,
      "没选空间不能列类型",
    ).toBe(true);
  });

  it("GitHub has no dev token switch and no type listing", () => {
    serve([], []);
    render(<IssueSyncBindingForm info={githubInfo()} />);
    expect(screen.queryByRole("switch", { name: /开发调试凭证|devToken/ })).toBeNull();
    expect(screen.queryByTestId(/work_item_type_key/)).toBeNull();
  });

  it("shows the dev token switch only when the host declares a token option", () => {
    serve([], []);
    const { unmount } = render(<IssueSyncBindingForm info={githubInfo()} />);
    expect(screen.queryByRole("switch", { name: /开发调试凭证|devToken/ })).toBeNull();
    unmount();
    render(<IssueSyncBindingForm info={feishuInfo({ tokenOption: null })} />);
    expect(screen.queryByRole("switch", { name: /开发调试凭证|devToken/ })).toBeNull();
  });

  it("explains one target per platform next to the target field", () => {
    serve([], []);
    render(<IssueSyncBindingForm info={githubInfo()} />);
    const key = "issues.sync.target.singleTarget";
    const text = screen.getByTestId("issue-sync-single-target-github").textContent ?? "";
    expect([zhPages[key], enPages[key], key].some((label) => text.includes(label))).toBe(true);
    expect(zhPages[key]).toContain("只能同步到一个目标");
    expect(enPages[key]).toContain("syncs to one target at a time");
  });
});

describe("issueSyncLogic token option", () => {
  it("adds or removes the declared token option key only", () => {
    expect(tokenOptions(FEISHU_TOKEN_OPTION, false)).toEqual({});
    expect(tokenOptions(FEISHU_TOKEN_OPTION, true)).toEqual(VIRTUAL);
    expect(
      withTokenOption({ work_item_type_key: "s", ...VIRTUAL }, FEISHU_TOKEN_OPTION, false),
    ).toEqual({ work_item_type_key: "s" });
    expect(withTokenOption({ work_item_type_key: "s" }, FEISHU_TOKEN_OPTION, true)).toEqual({
      work_item_type_key: "s",
      ...VIRTUAL,
    });
    expect(isDevToken(feishuInfo({ binding: { options: VIRTUAL } }))).toBe(true);
    expect(isDevToken(feishuInfo({ binding: null }))).toBe(false);
  });

  it("platforms without a token option never get one", () => {
    expect(tokenOptions(null, true)).toEqual({});
    expect(withTokenOption({ a: "1" }, undefined, true)).toEqual({ a: "1" });
    expect(isDevToken(githubInfo({ binding: { options: VIRTUAL } }))).toBe(false);
  });
});
