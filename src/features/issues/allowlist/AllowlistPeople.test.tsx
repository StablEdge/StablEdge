/**
 * 设置页里的白名单名单：进来读一次并列出每个人还剩多久；移出、续期、添加同事各调哪个宿主命令、
 * 带什么期限；名额满了不能再加；写失败把原因显示出来、名单不动；读失败给重试。
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ColleagueFetchResult } from "../../../components/Chat/colleagueMentions";
import type { DispatchAllowlistView } from "../../../generated/commands";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-1",
  currentAccountScopeGeneration: () => 1,
  isCurrentAccountScopeGeneration: () => true,
}));
const loadColleagueRoster = vi.hoisted(() => vi.fn());
vi.mock("../../../components/Chat/colleagueDirectory", () => ({ loadColleagueRoster }));
const fetchColleagueList = vi.hoisted(() =>
  vi.fn<(keyword: string) => Promise<ColleagueFetchResult>>(),
);
vi.mock("../../../components/Chat/colleagueMentions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../components/Chat/colleagueMentions")>()),
  fetchColleagueList,
}));

import { initI18n } from "../../../i18n";
import { CommandError } from "../../../platform/invoke";
import { expiresAfterDays } from "./allowlistLogic";
import { AllowlistPeople } from "./AllowlistPeople";
import { useDispatchAllowlistStore } from "./allowlistStore";
import { LIN_UUID, ZHOU_UUID_DASHED, allowlistEntry, allowlistView } from "./allowlistTestFixtures";
import { ALLOWLIST_ERROR_CODE } from "./constants";
import { ALLOWLIST_TEST_ID } from "./uiConstants";

/** 2026-11-16 10:00（本机时区）。 */
const NOW = new Date(2026, 10, 16, 10, 0, 0).getTime();
const MONTH = 30;
const WANG_UUID = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";

const zhou = allowlistEntry();
const lin = allowlistEntry({ userUuid: LIN_UUID, name: "林溪" });
const linExpired = allowlistEntry({
  userUuid: LIN_UUID,
  name: "林溪",
  expiresAt: NOW - 1,
  expired: true,
});
const brief = (uuid: string, name: string) => ({
  user_uuid: uuid,
  company_user_uuid: `c-${uuid}`,
  username: uuid,
  real_name: name,
});

/** 按命令名回结果；值是 Error 时让这次调用失败。 */
function answer(byCmd: Record<string, DispatchAllowlistView | Error>) {
  invokeCmd.mockImplementation(async (cmd: string) => {
    const result = byCmd[cmd];
    if (result instanceof Error) throw result;
    return result;
  });
}

const people = () => screen.getAllByTestId(ALLOWLIST_TEST_ID.person);
const personOf = (name: string) => {
  const found = people().find((person) => within(person).queryByText(name));
  if (!found) throw new Error(`名单里没有 ${name}`);
  return found;
};

beforeEach(async () => {
  await initI18n("zh-CN");
  invokeCmd.mockReset();
  loadColleagueRoster.mockReset();
  loadColleagueRoster.mockResolvedValue([
    brief(ZHOU_UUID_DASHED, "周岚"),
    brief(WANG_UUID, "王五"),
  ]);
  fetchColleagueList.mockReset();
  useDispatchAllowlistStore.setState(useDispatchAllowlistStore.getInitialState(), true);
});

describe("名单", () => {
  it("进来读一次，列出每个人和还剩多久", async () => {
    answer({
      [CMD.DISPATCH_ALLOWLIST_LIST]: allowlistView([
        zhou,
        allowlistEntry({
          userUuid: LIN_UUID,
          name: "林溪",
          expiresAt: expiresAfterDays(MONTH, NOW),
        }),
        allowlistEntry({ userUuid: WANG_UUID, name: "王五", active: false }),
      ]),
    });
    render(<AllowlistPeople now={NOW} />);
    expect(screen.getByText("正在读取名单")).toBeTruthy();
    await screen.findByText("周岚");
    expect(invokeCmd).toHaveBeenCalledWith(CMD.DISPATCH_ALLOWLIST_LIST);
    expect(within(personOf("周岚")).getByText("不限期")).toBeTruthy();
    expect(within(personOf("林溪")).getByText("剩 30 天")).toBeTruthy();
    expect(within(personOf("王五")).getByText("已离开企业")).toBeTruthy();
  });

  it("只有已到期的人有「续期」；已离开企业的只能移出", async () => {
    answer({
      [CMD.DISPATCH_ALLOWLIST_LIST]: allowlistView([
        zhou,
        linExpired,
        allowlistEntry({ userUuid: WANG_UUID, name: "王五", active: false, expired: true }),
      ]),
    });
    render(<AllowlistPeople now={NOW} />);
    await screen.findByText("周岚");
    expect(within(personOf("林溪")).getByText("已到期")).toBeTruthy();
    expect(within(personOf("林溪")).getByRole("button", { name: "为林溪续期" })).toBeTruthy();
    expect(within(personOf("周岚")).queryByRole("button", { name: /续期/ })).toBeNull();
    expect(within(personOf("王五")).queryByRole("button", { name: /续期/ })).toBeNull();
    expect(within(personOf("王五")).getByRole("button", { name: "把王五移出白名单" })).toBeTruthy();
  });

  it("读失败给提示，点「重试」再读", async () => {
    answer({ [CMD.DISPATCH_ALLOWLIST_LIST]: new Error("boom") });
    render(<AllowlistPeople now={NOW} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("名单没有读取成功");
    answer({ [CMD.DISPATCH_ALLOWLIST_LIST]: allowlistView([zhou]) });
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("周岚")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("移出与续期", () => {
  it("移出：调移出命令，名单换成宿主返回的", async () => {
    answer({
      [CMD.DISPATCH_ALLOWLIST_LIST]: allowlistView([lin, zhou]),
      [CMD.DISPATCH_ALLOWLIST_REMOVE]: allowlistView([zhou]),
    });
    render(<AllowlistPeople now={NOW} />);
    fireEvent.click(await screen.findByRole("button", { name: "把林溪移出白名单" }));
    await waitFor(() => expect(screen.queryByText("林溪")).toBeNull());
    expect(invokeCmd).toHaveBeenCalledWith(CMD.DISPATCH_ALLOWLIST_REMOVE, {
      userUuid: LIN_UUID,
      scopeToken: "scope-1",
    });
    expect(screen.getByText("周岚")).toBeTruthy();
  });

  it("续期：选 30 天，到期时刻取第 30 天的 23:59:59", async () => {
    const until = expiresAfterDays(MONTH, NOW);
    answer({
      [CMD.DISPATCH_ALLOWLIST_LIST]: allowlistView([linExpired]),
      [CMD.DISPATCH_ALLOWLIST_SET]: allowlistView([
        allowlistEntry({ userUuid: LIN_UUID, name: "林溪", expiresAt: until }),
      ]),
    });
    render(<AllowlistPeople now={NOW} />);
    fireEvent.click(await screen.findByRole("button", { name: "为林溪续期" }));
    fireEvent.click(await screen.findByRole("button", { name: "30 天" }));
    expect(await screen.findByText("剩 30 天")).toBeTruthy();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.DISPATCH_ALLOWLIST_SET, {
      userUuid: LIN_UUID,
      expiresAt: until,
      scopeToken: "scope-1",
    });
  });

  it("连不上后端：显示原因，名单不动", async () => {
    answer({
      [CMD.DISPATCH_ALLOWLIST_LIST]: allowlistView([lin, zhou]),
      [CMD.DISPATCH_ALLOWLIST_REMOVE]: new CommandError({
        code: ALLOWLIST_ERROR_CODE.ubUnavailable,
        message: "x",
        retryable: true,
      }),
    });
    render(<AllowlistPeople now={NOW} />);
    fireEvent.click(await screen.findByRole("button", { name: "把林溪移出白名单" }));
    expect(await screen.findByTestId(ALLOWLIST_TEST_ID.error)).toHaveTextContent(
      "连不上服务器，这次修改没有保存，联网后再试",
    );
    expect(screen.getByText("林溪")).toBeTruthy();
    expect(screen.getByText("周岚")).toBeTruthy();
  });
});

describe("添加同事", () => {
  it("先选人再选期限；已在名单里的人不列", async () => {
    answer({
      [CMD.DISPATCH_ALLOWLIST_LIST]: allowlistView([zhou]),
      [CMD.DISPATCH_ALLOWLIST_SET]: allowlistView([
        allowlistEntry({ userUuid: WANG_UUID, name: "王五" }),
        zhou,
      ]),
    });
    render(<AllowlistPeople now={NOW} />);
    await screen.findByText("周岚");
    fireEvent.click(screen.getByTestId(ALLOWLIST_TEST_ID.add));
    const candidate = await screen.findByTestId(ALLOWLIST_TEST_ID.candidate);
    expect(screen.getAllByTestId(ALLOWLIST_TEST_ID.candidate)).toHaveLength(1);
    expect(candidate).toHaveTextContent("王五");
    fireEvent.click(candidate);
    expect(await screen.findByText("为王五选择期限")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "不限期" }));
    await waitFor(() => expect(people()).toHaveLength(2));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.DISPATCH_ALLOWLIST_SET, {
      userUuid: WANG_UUID,
      expiresAt: null,
      scopeToken: "scope-1",
    });
  });

  it("名额满了：不能再加，并写明上限", async () => {
    answer({ [CMD.DISPATCH_ALLOWLIST_LIST]: allowlistView([lin, zhou], 2) });
    render(<AllowlistPeople now={NOW} />);
    await screen.findByText("周岚");
    expect(screen.getByTestId(ALLOWLIST_TEST_ID.add)).toBeDisabled();
    expect(screen.getByText("名单已满（2 人），移出后才能再添加")).toBeTruthy();
  });

  it("后端说名额已满：显示带上限的那一句", async () => {
    answer({
      [CMD.DISPATCH_ALLOWLIST_LIST]: allowlistView([zhou]),
      [CMD.DISPATCH_ALLOWLIST_SET]: new CommandError({
        code: ALLOWLIST_ERROR_CODE.full,
        message: "x",
        retryable: false,
      }),
    });
    render(<AllowlistPeople now={NOW} />);
    await screen.findByText("周岚");
    fireEvent.click(screen.getByTestId(ALLOWLIST_TEST_ID.add));
    fireEvent.click(await screen.findByTestId(ALLOWLIST_TEST_ID.candidate));
    fireEvent.click(await screen.findByRole("button", { name: "7 天" }));
    expect(await screen.findByTestId(ALLOWLIST_TEST_ID.error)).toHaveTextContent(
      "名单已满（50 人），移出后才能再添加",
    );
    expect(people()).toHaveLength(1);
  });
});
