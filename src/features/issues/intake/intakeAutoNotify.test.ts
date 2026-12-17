/**
 * 命中规则、宿主已自动接收的单：不弹来新单的那种通知，另弹一条信息类的「已自动接收 N 个任务」
 * （只在后台弹，用户 11-19 定）。静默执行本身不受影响：这里只读列表，不发任何接受类命令。
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
const sendBackgroundNotification = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/notification", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/notification")>()),
  sendBackgroundNotification,
}));

import type { IntakeItem } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import {
  clearAccountScopeToken,
  installAccountScopeToken,
  resetAccountScopeForTest,
} from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { DESKTOP_NOTIFY_KIND } from "../../../platform/notification";
import { issueNotifyTarget } from "../../collab/colleague-notify/issueNotifyTarget";
import { AUTO_ACCEPTED_WINDOW_MS } from "../pending/pendingItemConstants";
import { autoAcceptedIntake, PENDING_NOW } from "../pending/pendingItemTestFixtures";
import {
  freshAutoAccepted,
  INTAKE_AUTO_NOTIFY_BODY_MAX,
  intakeAutoNotifyDedupeKey,
  setFreshPendingHandler,
} from "./intakeNotify";
import { intakeHeadline } from "./intakeLogic";
import { useIntakeStore } from "./intakeStore";
import { intakeItem, intakeListing } from "./intakeTestFixtures";

const TOKEN = {
  authTenantId: "t",
  principalKey: "p",
  storageTenantKey: "st",
  storageUserKey: "su",
  generation: 1,
};
/** 成员的待处理单（不在提醒名单的判定范围内，本来就不弹通知）。 */
const PENDING = intakeItem({ id: "in-p" });
/** 提醒名单里的外部人员：他的单还在待处理时会弹来新单的通知。 */
const WATCHED_ACTOR = { actorTrust: "external", notifyQuiet: false } as Partial<IntakeItem>;
const AUTO = autoAcceptedIntake();
const auto = (n: number) => autoAcceptedIntake({ id: `in-auto-${n}`, issueId: `iss-auto-${n}` });
const EXPIRED = autoAcceptedIntake({
  id: "in-old",
  decidedAt: PENDING_NOW - AUTO_ACCEPTED_WINDOW_MS - 1,
});

/** 被折叠的外部单：列表「已自动接收」子段不列它，通知也不提。 */
const QUIET_AUTO = autoAcceptedIntake({
  id: "in-quiet-auto",
  ...({ actorTrust: "external", notifyQuiet: true } as Partial<IntakeItem>),
});

/** 宿主的列表：只看待处理时不含已处理的单。 */
let hostItems: IntakeItem[] = [];
const isPending = (item: IntakeItem) => item.state === "pending";
function hostListing(args?: { pendingOnly?: boolean }) {
  return intakeListing(args?.pendingOnly ? hostItems.filter(isPending) : hostItems);
}

const refresh = () => useIntakeStore.getState().refresh();
const sentKeys = () =>
  sendBackgroundNotification.mock.calls.map(([, , , options]) => options.dedupeKey);
/** 除了读列表以外发给宿主的命令。 */
const writes = () => invokeCmd.mock.calls.filter(([cmd]) => cmd !== CMD.ISSUE_INTAKE_LIST);

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  hostItems = [PENDING];
  invokeCmd.mockReset();
  invokeCmd.mockImplementation(async (cmd: string, args?: { pendingOnly?: boolean }) =>
    cmd === CMD.ISSUE_INTAKE_LIST ? hostListing(args) : null,
  );
  sendBackgroundNotification.mockReset();
  resetAccountScopeForTest();
  installAccountScopeToken(TOKEN);
  useIntakeStore.setState(useIntakeStore.getInitialState(), true);
  vi.spyOn(Date, "now").mockReturnValue(PENDING_NOW);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("freshAutoAccepted", () => {
  it("第一次读到不算；之后只算新出现、还在保留期内、没被折叠的", () => {
    const items = [AUTO, auto(2), EXPIRED, QUIET_AUTO];
    expect(freshAutoAccepted(null, items, PENDING_NOW)).toEqual([]);
    const fresh = freshAutoAccepted(new Set([AUTO.id]), items, PENDING_NOW);
    expect(fresh.map((item) => item.id)).toEqual(["in-auto-2"]);
  });
});

describe("已自动接收的后台通知", () => {
  it("首次只记下；之后新自动接收一条时弹一条信息类通知，点击目标是建成的任务", async () => {
    hostItems = [PENDING, auto(0)];
    await refresh();
    expect(sendBackgroundNotification).not.toHaveBeenCalled();
    hostItems = [PENDING, auto(0), AUTO];
    await refresh();
    expect(sendBackgroundNotification).toHaveBeenCalledTimes(1);
    const [title, body, target, options] = sendBackgroundNotification.mock.calls[0]!;
    expect(title).toBe("已自动接收 1 个任务");
    expect(body).toContain(intakeHeadline(AUTO));
    expect(target).toEqual(issueNotifyTarget("iss-auto"));
    expect(options).toEqual({
      kind: DESKTOP_NOTIFY_KIND.INFO,
      dedupeKey: intakeAutoNotifyDedupeKey([AUTO.id]),
      backgroundOnly: true,
      topic: "todo",
    });
    await refresh();
    expect(sendBackgroundNotification).toHaveBeenCalledTimes(1);
  });

  it("自动接收的单不弹来新单的通知，全程只读列表、不发接受类命令", async () => {
    const remindNew = vi.fn();
    const unregister = setFreshPendingHandler(remindNew);
    await refresh();
    // 名单里的人的单直接被宿主自动接收：只有「已自动接收」这一条。
    hostItems = [PENDING, autoAcceptedIntake(WATCHED_ACTOR)];
    await refresh();
    expect(sentKeys()).toEqual([intakeAutoNotifyDedupeKey([AUTO.id])]);
    expect(remindNew).not.toHaveBeenCalled();
    // 对照：同一个人的单还在待处理时，交给的是来新单的提醒。
    // 原断言 sentKeys() 里紧跟一条 intakeNotifyDedupeKey("in-w")：0.4.6 起新单由 os-notify 选路提醒，
    // 不再在这里直接弹系统通知。
    hostItems = [...hostItems, intakeItem({ id: "in-w", ...WATCHED_ACTOR })];
    await refresh();
    expect(sentKeys()).toEqual([intakeAutoNotifyDedupeKey([AUTO.id])]);
    expect(
      remindNew.mock.calls.flatMap(([items]) => items.map((item: IntakeItem) => item.id)),
    ).toEqual(["in-w"]);
    unregister();
    expect(writes()).toEqual([]);
    // 仍留在「已自动接收」里，不计入待处理件数。
    expect(useIntakeStore.getState().autoAccepted.map((item) => item.id)).toEqual([AUTO.id]);
    expect(useIntakeStore.getState().listing?.pendingCount).toBe(2);
  });

  it("同一次读到几条合成一条：标题写件数，正文最多列几条，不带点击目标", async () => {
    await refresh();
    const batch = [auto(1), auto(2), auto(3), auto(4)];
    hostItems = [PENDING, ...batch];
    await refresh();
    expect(sendBackgroundNotification).toHaveBeenCalledTimes(1);
    const [title, body, target, options] = sendBackgroundNotification.mock.calls[0]!;
    expect(title).toBe("已自动接收 4 个任务");
    expect(String(body).split("\n")).toHaveLength(INTAKE_AUTO_NOTIFY_BODY_MAX);
    expect(target).toBeUndefined();
    expect(options.dedupeKey).toBe("intake-auto:in-auto-1,in-auto-2,in-auto-3,in-auto-4");
  });

  it("超过保留期的不弹；列全部时同样只弹一次", async () => {
    await useIntakeStore.getState().setPendingOnly(false);
    hostItems = [PENDING, EXPIRED];
    await refresh();
    expect(sendBackgroundNotification).not.toHaveBeenCalled();
    hostItems = [PENDING, EXPIRED, AUTO];
    await refresh();
    await refresh();
    expect(sentKeys()).toEqual([intakeAutoNotifyDedupeKey([AUTO.id])]);
  });

  it("换了账号后第一次读到只记下，不把新账号已有的单弹出来", async () => {
    await refresh();
    clearAccountScopeToken();
    installAccountScopeToken({ ...TOKEN, generation: 2 });
    hostItems = [AUTO];
    await refresh();
    expect(sendBackgroundNotification).not.toHaveBeenCalled();
    hostItems = [AUTO, auto(2)];
    await refresh();
    expect(sentKeys()).toEqual([intakeAutoNotifyDedupeKey(["in-auto-2"])]);
  });
});
