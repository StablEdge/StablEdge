/**
 * 待接入组头（横幅拆成标题行附件之后）：ⓘ 说明、非默认模式标签、「显示全部」只在有藏起来的
 * 条目时出现、刷新图标触发拉取并在拉取中禁用；没有出错时组头下不再挂横幅。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import { INTAKE_DEFAULT_MODE, INTAKE_MODES } from "../intake/constants";
import { useIntakeStore } from "../intake/intakeStore";
import { intakeItem, intakeListing } from "../intake/intakeTestFixtures";
import { useIssueListCollapsedStore } from "./collapsedGroupsStore";
import { groupRows, intakeRow } from "./groupRows";
import { IntakeGroupActions, IntakeGroupAside, IntakeGroupBar } from "./IntakeGroupBar";
import { IssueGroupSection } from "./IssueGroupSection";

const PENDING = intakeItem();
const NON_DEFAULT_MODE = INTAKE_MODES.find((mode) => mode !== INTAKE_DEFAULT_MODE)!;
const POLL_NAME = /issues\.intake\.pollNow|立即拉取/;
const SHOW_ALL = /issues\.intake\.showAll|显示全部/;
const SHOW_PENDING = /issues\.intake\.showPending|只看待处理/;

function renderHead(items = [PENDING]) {
  const group = groupRows(items.map(intakeRow), "overview").find((g) => g.key === "intake")!;
  return render(
    <IssueGroupSection
      group={group}
      activeId={null}
      now={0}
      onOpen={() => {}}
      banner={<IntakeGroupBar />}
      headAside={<IntakeGroupAside />}
      headActions={<IntakeGroupActions />}
    />,
  );
}

describe("待接入组头", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue(null);
    useIssueListCollapsedStore.setState({ collapsed: [] });
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
    useIntakeStore.setState({ listing: intakeListing([PENDING]), hiddenCount: 0 });
  });

  it("没有出错时组头下不挂横幅，说明收进组名旁的 ⓘ", () => {
    renderHead();
    expect(screen.queryByTestId("intake-group-bar")).toBeNull();
    expect(
      screen.getByRole("button", { name: /issues\.intake\.offlineHint|电脑关机期间/ }),
    ).toBeTruthy();
  });

  it("非默认模式时在组名旁显示模式标签", () => {
    useIntakeStore.setState({ listing: intakeListing([PENDING], { mode: NON_DEFAULT_MODE }) });
    renderHead();
    expect(screen.getByTestId("intake-mode-tag").textContent).toMatch(
      new RegExp(`issues\\.intake\\.modeTag\\.${NON_DEFAULT_MODE}|模式`),
    );
  });

  it("默认模式时不显示模式标签", () => {
    useIntakeStore.setState({ listing: intakeListing([PENDING], { mode: INTAKE_DEFAULT_MODE }) });
    renderHead();
    expect(screen.queryByTestId("intake-mode-tag")).toBeNull();
  });

  it("没有被藏起来的条目时不显示「显示全部」", () => {
    renderHead();
    expect(screen.queryByRole("button", { name: SHOW_ALL })).toBeNull();
  });

  it("多查失败（条数未知）时不显示「显示全部」，列表照常", () => {
    useIntakeStore.setState({ hiddenCount: null });
    renderHead();
    expect(screen.queryByRole("button", { name: SHOW_ALL })).toBeNull();
    expect(screen.getByText(PENDING.title)).toBeTruthy();
  });

  it("有藏起来的条目时显示「显示全部」，点了展开全部并换成「只看待处理」", async () => {
    useIntakeStore.setState({ hiddenCount: 2 });
    renderHead();
    fireEvent.click(screen.getByRole("button", { name: SHOW_ALL }));
    await waitFor(() => expect(useIntakeStore.getState().pendingOnly).toBe(false));
    const list = invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.ISSUE_INTAKE_LIST);
    expect(list.at(-1)?.[1]).toEqual({ pendingOnly: false });
    expect(screen.getByRole("button", { name: SHOW_PENDING })).toBeTruthy();
  });

  it("刷新图标触发立即拉取，拉取中禁用，悬停提示带最近一次拉取", async () => {
    let release: () => void = () => undefined;
    invokeCmd.mockImplementation((cmd: string) =>
      cmd === CMD.ISSUE_INTAKE_POLL_NOW
        ? new Promise<null>((resolve) => (release = () => resolve(null)))
        : Promise.resolve(null),
    );
    renderHead();
    const refresh = screen.getByRole("button", { name: POLL_NAME });
    expect(refresh.getAttribute("title")).toMatch(/issues\.intake\.pollNowTitle|立即拉取 ·/);
    fireEvent.click(refresh);
    expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_INTAKE_POLL_NOW)).toBe(true);
    expect((refresh as HTMLButtonElement).disabled).toBe(true);
    await act(async () => release());
    await waitFor(() => expect((refresh as HTMLButtonElement).disabled).toBe(false));
  });

  it("待接入为 0 时组头照常：组名、件数、说明、ⓘ 与刷新都在", () => {
    useIntakeStore.setState({ listing: intakeListing([]) });
    renderHead([]);
    const section = document.querySelector("section[data-group='intake']")!;
    expect(section.textContent).toContain("0");
    // 原断言匹配「接入后才算任务」；用户 11-19 定「接入」统一改「接受」，只换了这个词。
    expect(section.textContent).toMatch(/issues\.list\.groupHint\.intake|接受后才算任务/);
    expect(screen.getByRole("button", { name: POLL_NAME })).toBeTruthy();
    expect(screen.getByRole("button", { expanded: true })).toBeTruthy();
  });
});
