/**
 * Q332：详情里「提醒此人 / 不再提醒」、store 的 setNotifyWatch、来新单时交给提醒。
 * 怎么提醒（系统通知、提示条、轻提示）见 `os-notify/todoNewReminder.test.ts`。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-1",
}));
const sendBackgroundNotification = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/notification", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/notification")>()),
  sendBackgroundNotification,
}));

import type { IntakeItem } from "../../../generated/commands";
import { CMD } from "../../../platform/commands";
import { intakeActorLabel, type IntakeTranslate } from "./intakeLogic";
import {
  freshPendingItems,
  intakeNotifyLine,
  pendingIds,
  setFreshPendingHandler,
} from "./intakeNotify";
import { IntakeNotifyWatchButton } from "./IntakeNotifyWatchButton";
import { useIntakeStore } from "./intakeStore";
import { intakeItem, intakeListing, quietIntakeItem } from "./intakeTestFixtures";

const QUIET = quietIntakeItem({ id: "in-q" });
const WATCHED = intakeItem({
  id: "in-w",
  ...({ actorTrust: "external", notifyQuiet: false } as Partial<IntakeItem>),
});
const MEMBER = intakeItem({ id: "in-m" });

const remind = vi.fn();
let unregister: () => void = () => {};

describe("提醒名单（Q332）", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    sendBackgroundNotification.mockReset();
    remind.mockReset();
    unregister = setFreshPendingHandler(remind);
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
  });

  afterEach(() => {
    unregister();
  });

  it("折叠的外部单显示「提醒此人」，点了只传单 id，结果就地替换", async () => {
    useIntakeStore.setState({ listing: intakeListing([QUIET]) });
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_INTAKE_NOTIFY_WATCH_SET) return { ...QUIET, notifyQuiet: false };
      if (cmd === CMD.ISSUE_INTAKE_LIST) return intakeListing([QUIET]);
      return null;
    });
    render(<IntakeNotifyWatchButton item={QUIET} />);
    const button = screen.getByRole("button", { name: /notifyWatch\.add|提醒此人/ });
    fireEvent.click(button);
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_INTAKE_NOTIFY_WATCH_SET, {
        intakeId: "in-q",
        watch: true,
        scopeToken: "scope-1",
      }),
    );
  });

  it("已在名单的显示「不再提醒」；成员的单不显示；出错就地提示", async () => {
    invokeCmd.mockRejectedValue({ code: "ISSUE_INTAKE_ACTOR_ID_MISSING", message: "x" });
    const { rerender } = render(<IntakeNotifyWatchButton item={WATCHED} />);
    fireEvent.click(screen.getByRole("button", { name: /notifyWatch\.remove|不再提醒/ }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(invokeCmd.mock.calls[0]?.[1]).toMatchObject({ intakeId: "in-w", watch: false });
    rerender(<IntakeNotifyWatchButton item={MEMBER} />);
    expect(screen.queryByTestId("intake-notify-watch")).toBeNull();
  });

  it("新单判定：第一次读到不算；之后算新出现的、不折叠的、不是同事转发转成的", () => {
    const COLLEAGUE = intakeItem({ id: "in-c", source: "colleague" });
    const listing = intakeListing([QUIET, WATCHED, MEMBER, COLLEAGUE]);
    expect(freshPendingItems(null, listing)).toEqual([]);
    // 原断言只有 ["in-w"]（只算外部人员）。用户 12-01 定新待办都要提醒（系统通知方案 N1、N2），
    // 成员的单也算；折叠的外部单和同事转发转成的照旧不算。
    expect(freshPendingItems(new Set(), listing).map((item) => item.id)).toEqual(["in-w", "in-m"]);
    expect(freshPendingItems(pendingIds(listing), listing)).toEqual([]);
  });

  it("refresh：首次只记下，之后把新单交给提醒；只读列表、不发写命令", async () => {
    let items = [QUIET];
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === CMD.ISSUE_INTAKE_LIST ? intakeListing(items) : null,
    );
    await useIntakeStore.getState().refresh();
    expect(remind).not.toHaveBeenCalled();
    items = [QUIET, WATCHED, MEMBER, quietIntakeItem({ id: "in-q2" })];
    await useIntakeStore.getState().refresh();
    // 原断言：直接弹一条 sendBackgroundNotification（目标「待接受」、dedupeKey intake:in-w）。
    // 0.4.6 起由 os-notify 按前台 / 后台选路、合并件数，这里只管交出去的是哪几条。
    expect(remind).toHaveBeenCalledTimes(1);
    expect(remind.mock.calls[0]![0].map((item: IntakeItem) => item.id)).toEqual(["in-w", "in-m"]);
    expect(sendBackgroundNotification).not.toHaveBeenCalled();
    await useIntakeStore.getState().refresh();
    expect(remind).toHaveBeenCalledTimes(1);
    // 提醒只读列表：不替用户接受、拒绝，也不发别的写命令。
    expect(invokeCmd.mock.calls.filter(([cmd]) => cmd !== CMD.ISSUE_INTAKE_LIST)).toEqual([]);
  });

  it("飞书来单的通知不显示裸 open_id，没有显示名时用「飞书用户」兜底", () => {
    const FEISHU = intakeItem({
      id: "in-f",
      source: "feishu",
      actor: "ou_0123456789abcdef",
      actorDisplay: null,
      ...({ actorTrust: "external", notifyQuiet: false } as Partial<IntakeItem>),
    } as Partial<IntakeItem>);
    // 原来走 refresh 后看 sendBackgroundNotification 的正文；新单不再由这里直接弹，改为直接看通知里
    // 发起人那一行（「已自动接收」通知仍用它）。测试里 i18n 没有初始化，`i18n.t` 回 undefined，
    // 所以正文和原断言一样先转成字符串；发起人用原样返回键名的 t 直接看，确认走的是来源兆底。
    expect(String(intakeNotifyLine(FEISHU))).not.toContain("ou_0123456789abcdef");
    const echoKey: IntakeTranslate = (key) => key;
    expect(intakeActorLabel(FEISHU, echoKey)).not.toContain("ou_0123456789abcdef");
  });
});
