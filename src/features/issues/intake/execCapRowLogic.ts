/**
 * 任务详情「运行命令」下拉行的纯函数：派发人是谁、点一个选项要做什么、来源小字和默认值原因怎么写、
 * 小字后面跟什么动作、菜单里白名单那一块是什么形态。
 *
 * 生效值、默认值及原因、手动值都来自宿主（`execCapRowModel`），这里只决定怎么显示，不自己推算。
 */
import type { TFunction } from "i18next";
import type { ExecChoice, ExecDefaultReason, IssueRecord } from "../../../generated/commands";
import type { RemainingTerm } from "../allowlist/allowlistTerm";
import { remainingTermText } from "../allowlist/allowlistText";
import { ALLOWLIST_REMAINING } from "../allowlist/constants";
import { COLLEAGUE_ROLE } from "../colleague/constants";
import { colleagueInfoOf } from "../colleague/kindGuards";
import { EXEC_DEFAULT_REASON } from "./execCapConstants";
import {
  EXEC_CAP_ALLOWLIST_MODE,
  EXEC_CAP_FOLLOW_UP,
  EXEC_CAP_PICK,
  EXEC_CAP_ROW_KEY,
  EXEC_CAP_SOURCE_KEY,
  EXEC_CAP_VALUE_KEY,
  EXEC_CAP_WHY_KEY,
  type ExecCapAllowlistMode,
  type ExecCapFollowUp,
  type ExecCapPick,
} from "./execCapRowConstants";
import type { ExecCapRowModel } from "./execCapRowModel";

/** 派发人：`name` 取不到时为空串，显示时换成「派发人」。 */
export interface ExecCapAssigner {
  userUuid: string;
  name: string;
}

/**
 * 这条任务的派发人。只有同事派给我的任务才有：本机是接收方时，派任务映射里记的「对方」就是派发人
 * （与宿主 `exec_cap_choice::received` 同口径）。外部来源、我派出去的任务返回 null。
 */
export function execCapAssigner(issue: IssueRecord): ExecCapAssigner | null {
  const info = colleagueInfoOf(issue);
  if (!info || info.role !== COLLEAGUE_ROLE.assignee) return null;
  const userUuid = info.assigneeUserUuid.trim();
  return userUuid ? { userUuid, name: info.assigneeDisplay.trim() } : null;
}

export function execCapAssignerName(
  assigner: ExecCapAssigner | null,
  t: TFunction<"pages">,
): string {
  return assigner?.name || t(EXEC_CAP_ROW_KEY.assigner);
}

/**
 * 点菜单里一个选项要做的事。选的是默认值：有手动值就清掉（跟随默认），没有就不用做；
 * 选的不是默认值：设成手动值，已经是这个手动值就不用做。
 */
export function execCapPick(row: ExecCapRowModel, choice: ExecChoice): ExecCapPick {
  if (choice === row.defaultValue) {
    return row.manual === null ? EXEC_CAP_PICK.none : EXEC_CAP_PICK.reset;
  }
  return row.manual === choice ? EXEC_CAP_PICK.none : EXEC_CAP_PICK.choose;
}

/**
 * 来源小字后面跟的动作：跟随默认、且默认值是因为白名单到期才不允许时给「重新加入白名单」，
 * 是因为上级关系没确认时给「重新确认」。本人手动改过的不给。
 */
export function execCapFollowUp(row: ExecCapRowModel): ExecCapFollowUp | null {
  if (row.manual !== null) return null;
  if (row.defaultReason === EXEC_DEFAULT_REASON.allowlistLapsed) return EXEC_CAP_FOLLOW_UP.rejoin;
  if (row.defaultReason === EXEC_DEFAULT_REASON.relationUnknown) return EXEC_CAP_FOLLOW_UP.recheck;
  return null;
}

/**
 * 菜单里白名单那一块：不在名单、上级关系未确认的可以加入；到期的可以重新加入；在名单里的显示期限、
 * 可以移出。垂直上级、外部来源没有这一块。
 */
export function execCapAllowlistMode(
  reason: ExecDefaultReason | null,
): ExecCapAllowlistMode | null {
  switch (reason) {
    case EXEC_DEFAULT_REASON.notAllowlisted:
    case EXEC_DEFAULT_REASON.relationUnknown:
      return EXEC_CAP_ALLOWLIST_MODE.add;
    case EXEC_DEFAULT_REASON.allowlistLapsed:
      return EXEC_CAP_ALLOWLIST_MODE.rejoin;
    case EXEC_DEFAULT_REASON.allowlisted:
      return EXEC_CAP_ALLOWLIST_MODE.listed;
    default:
      return null;
  }
}

/** 「白名单」或「白名单，剩 6 天」；不限期、名单还没读到时只写「白名单」。 */
function allowlistedSource(term: RemainingTerm | null, t: TFunction<"pages">): string {
  const plain = t(EXEC_CAP_SOURCE_KEY[EXEC_DEFAULT_REASON.allowlisted]);
  if (term === null) return plain;
  if (term.kind !== ALLOWLIST_REMAINING.days && term.kind !== ALLOWLIST_REMAINING.today) {
    return plain;
  }
  return t(EXEC_CAP_ROW_KEY.sourceAllowlistedTerm, { term: remainingTermText(term, t) });
}

/**
 * 按钮下方的来源小字。按手动值判断，不拿生效值和默认值比：本人改过就写「你已为这条任务改为…」；
 * 否则写默认值的来源，白名单到期、上级关系未确认各有一句。`term` 是派发人在白名单里还剩多久，
 * 不在名单或名单还没读到时为 null。
 */
export function execCapNote(
  row: ExecCapRowModel,
  term: RemainingTerm | null,
  t: TFunction<"pages">,
): string {
  if (row.manual !== null) {
    return t(EXEC_CAP_ROW_KEY.noteManual, { value: t(EXEC_CAP_VALUE_KEY[row.manual]) });
  }
  const reason = row.defaultReason;
  if (reason === null) return t(EXEC_CAP_ROW_KEY.defaultLabel);
  if (reason === EXEC_DEFAULT_REASON.allowlistLapsed) return t(EXEC_CAP_ROW_KEY.noteLapsed);
  if (reason === EXEC_DEFAULT_REASON.relationUnknown) return t(EXEC_CAP_ROW_KEY.noteUnknown);
  const source =
    reason === EXEC_DEFAULT_REASON.allowlisted
      ? allowlistedSource(term, t)
      : t(EXEC_CAP_SOURCE_KEY[reason]);
  return t(EXEC_CAP_ROW_KEY.noteDefault, { source });
}

/** 菜单里默认值下面的一句原因；宿主没给原因时为 null。 */
export function execCapWhy(
  reason: ExecDefaultReason | null,
  assigner: ExecCapAssigner | null,
  t: TFunction<"pages">,
): string | null {
  if (reason === null) return null;
  return t(EXEC_CAP_WHY_KEY[reason], { name: execCapAssignerName(assigner, t) });
}
