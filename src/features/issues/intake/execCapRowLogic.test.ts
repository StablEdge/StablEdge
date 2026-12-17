/**
 * 「运行命令」下拉行的纯函数：派发人取谁、点一个选项是设手动值还是清手动值、来源小字和原因句怎么写、
 * 小字后面跟什么动作、菜单里白名单那一块是什么形态。
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { IssueExecCapState } from "../../../generated/commands";
import { i18n, initI18n } from "../../../i18n";
import { ALLOWLIST_REMAINING } from "../allowlist/constants";
import { assignedOutIssue, receivedIssue } from "../colleague/receivedTestFixtures";
import { ISSUE_I18N_NS } from "../constants";
import { issueRecord } from "../issueTestFixtures";
import { EXEC_CHOICE, EXEC_DEFAULT_REASON } from "./execCapConstants";
import { EXEC_CAP_ALLOWLIST_MODE, EXEC_CAP_FOLLOW_UP, EXEC_CAP_PICK } from "./execCapRowConstants";
import {
  execCapAllowlistMode,
  execCapAssigner,
  execCapFollowUp,
  execCapNote,
  execCapPick,
  execCapWhy,
} from "./execCapRowLogic";
import { execCapRowModel, type ExecCapRowModel } from "./execCapRowModel";
import { execCapState } from "./execCapTestFixtures";

const WEEK = 7;
const ALICE = { userUuid: "alice", name: "Alice" };

function rowOf(patch: Partial<IssueExecCapState> = {}): ExecCapRowModel {
  const row = execCapRowModel(execCapState(patch));
  if (!row) throw new Error("这组状态整理不出一行");
  return row;
}

const t = () => i18n.getFixedT(null, ISSUE_I18N_NS);

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("execCapAssigner", () => {
  it("同事派给我的任务：派任务映射里记的对方就是派发人", () => {
    expect(execCapAssigner(receivedIssue("accepted"))).toEqual(ALICE);
  });

  it("我派出去的任务、不是同事派来的任务：没有派发人", () => {
    expect(execCapAssigner(assignedOutIssue("accepted"))).toBeNull();
    expect(execCapAssigner(issueRecord())).toBeNull();
  });
});

describe("execCapPick", () => {
  it("跟随默认时：选默认值不用做，选另一个设手动值", () => {
    const row = rowOf();
    expect(execCapPick(row, EXEC_CHOICE.deny)).toBe(EXEC_CAP_PICK.none);
    expect(execCapPick(row, EXEC_CHOICE.allow)).toBe(EXEC_CAP_PICK.choose);
  });

  it("有手动值时：选回默认值是清掉手动值，选同一个不用做", () => {
    const row = rowOf({ effective: EXEC_CHOICE.allow, manual: EXEC_CHOICE.allow });
    expect(execCapPick(row, EXEC_CHOICE.deny)).toBe(EXEC_CAP_PICK.reset);
    expect(execCapPick(row, EXEC_CHOICE.allow)).toBe(EXEC_CAP_PICK.none);
  });

  it("手动值和默认值相同（默认值后来变了）：选它清掉手动值，选另一个设手动值", () => {
    const row = rowOf({ manual: EXEC_CHOICE.deny });
    expect(execCapPick(row, EXEC_CHOICE.deny)).toBe(EXEC_CAP_PICK.reset);
    expect(execCapPick(row, EXEC_CHOICE.allow)).toBe(EXEC_CAP_PICK.choose);
  });
});

describe("execCapFollowUp / execCapAllowlistMode", () => {
  it("白名单到期给「重新加入白名单」，上级关系未确认给「重新确认」，其余不给", () => {
    const lapsed = { defaultReason: EXEC_DEFAULT_REASON.allowlistLapsed };
    const unknown = { defaultReason: EXEC_DEFAULT_REASON.relationUnknown };
    expect(execCapFollowUp(rowOf(lapsed))).toBe(EXEC_CAP_FOLLOW_UP.rejoin);
    expect(execCapFollowUp(rowOf(unknown))).toBe(EXEC_CAP_FOLLOW_UP.recheck);
    expect(execCapFollowUp(rowOf())).toBeNull();
  });

  it("本人手动改过的不给跟随动作", () => {
    const row = rowOf({
      defaultReason: EXEC_DEFAULT_REASON.allowlistLapsed,
      effective: EXEC_CHOICE.allow,
      manual: EXEC_CHOICE.allow,
    });
    expect(execCapFollowUp(row)).toBeNull();
  });

  it("白名单那一块：不在名单和关系未确认可加入，到期可重新加入，在名单可移出，其余没有", () => {
    const R = EXEC_DEFAULT_REASON;
    expect(execCapAllowlistMode(R.notAllowlisted)).toBe(EXEC_CAP_ALLOWLIST_MODE.add);
    expect(execCapAllowlistMode(R.relationUnknown)).toBe(EXEC_CAP_ALLOWLIST_MODE.add);
    expect(execCapAllowlistMode(R.allowlistLapsed)).toBe(EXEC_CAP_ALLOWLIST_MODE.rejoin);
    expect(execCapAllowlistMode(R.allowlisted)).toBe(EXEC_CAP_ALLOWLIST_MODE.listed);
    expect(execCapAllowlistMode(R.verticalSuperior)).toBeNull();
    expect(execCapAllowlistMode(R.externalSource)).toBeNull();
    expect(execCapAllowlistMode(null)).toBeNull();
  });
});

describe("execCapNote", () => {
  it("本人改过：写明是本人改的，不看默认值来源", () => {
    const row = rowOf({ effective: EXEC_CHOICE.allow, manual: EXEC_CHOICE.allow });
    expect(execCapNote(row, null, t())).toBe("你已为这条任务改为允许");
  });

  it("跟随默认：写默认值来自哪里", () => {
    const superior = rowOf({
      effective: EXEC_CHOICE.allow,
      defaultValue: EXEC_CHOICE.allow,
      defaultReason: EXEC_DEFAULT_REASON.verticalSuperior,
    });
    expect(execCapNote(superior, null, t())).toBe("默认值 · 垂直上级");
    expect(execCapNote(rowOf(), null, t())).toBe("默认值 · 不在白名单");
    const external = rowOf({ defaultReason: EXEC_DEFAULT_REASON.externalSource });
    expect(execCapNote(external, null, t())).toBe("默认值 · 外部来源");
  });

  it("白名单：有期限时带上还剩多久，不限期或名单没读到时只写白名单", () => {
    const row = rowOf({
      effective: EXEC_CHOICE.allow,
      defaultValue: EXEC_CHOICE.allow,
      defaultReason: EXEC_DEFAULT_REASON.allowlisted,
    });
    const days = { kind: ALLOWLIST_REMAINING.days, days: WEEK } as const;
    expect(execCapNote(row, days, t())).toBe("默认值 · 白名单，剩 7 天");
    expect(execCapNote(row, { kind: ALLOWLIST_REMAINING.today }, t())).toBe(
      "默认值 · 白名单，今天到期",
    );
    expect(execCapNote(row, { kind: ALLOWLIST_REMAINING.forever }, t())).toBe("默认值 · 白名单");
    expect(execCapNote(row, null, t())).toBe("默认值 · 白名单");
  });

  it("白名单到期、上级关系未确认各有一句；宿主没给原因只写默认值", () => {
    const lapsed = rowOf({ defaultReason: EXEC_DEFAULT_REASON.allowlistLapsed });
    const unknown = rowOf({ defaultReason: EXEC_DEFAULT_REASON.relationUnknown });
    expect(execCapNote(lapsed, null, t())).toBe("白名单已到期，已改回不允许");
    expect(execCapNote(unknown, null, t())).toBe("上级关系未确认，暂不允许");
    expect(execCapNote(rowOf({ defaultReason: null }), null, t())).toBe("默认值");
  });
});

describe("execCapWhy", () => {
  it("带派发人名字；名字取不到时写「派发人」", () => {
    const R = EXEC_DEFAULT_REASON;
    expect(execCapWhy(R.verticalSuperior, ALICE, t())).toBe("Alice是你的垂直上级");
    expect(execCapWhy(R.allowlistLapsed, ALICE, t())).toBe("Alice的白名单期限已到");
    expect(execCapWhy(R.allowlisted, { userUuid: "alice", name: "" }, t())).toBe(
      "派发人在白名单中",
    );
  });

  it("外部来源不带名字；宿主没给原因时没有这一句", () => {
    expect(execCapWhy(EXEC_DEFAULT_REASON.externalSource, null, t())).toBe(
      "这条任务来自 GitHub、飞书等外部来源",
    );
    expect(execCapWhy(null, ALICE, t())).toBeNull();
  });
});
