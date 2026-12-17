/**
 * 同事提示条上的动作：「查看」「全部标为已读」。
 *
 * 这里只做两件事：打开界面（同事消息里的会话，或待办页），和标已读。不调用任何接受、拒绝、执行类
 * 的命令，不往对话里写内容，也不把同事的内容交给 Agent——「静默执行」的两种机制不受影响，上级
 * 派来的任务仍要用户自己在待办页点接受。
 */
import { toColleagueConversationId } from "../../messages/panel-focus/conversationId";
import { openMessagePanelAt } from "../../messages/panel-focus/messagePanelFocusStore";
import {
  useIssuesPageRequestStore,
  type IssuesPageRequest,
} from "../../issues/issuesPageRequestStore";
import { DEFAULT_ISSUE_LIST_VIEW } from "../../issues/list/constants";
import { readOnOpen } from "../../notifications/readOnOpen";
import { activateNotifyTargetLocally } from "../../desktop-notification/notifyActivation";
import { useOsStripStore } from "../../os-notify/osStripStore";
import { STRIP_ROW, STRIP_TARGET, type StripRow } from "./stripConstants";
import type { ColleagueStripItem } from "./stripItems";
import { useColleagueStripStore } from "./stripStore";

/** 待办页落到哪：待接受的两类都先回到总览（「待接受」在最上面），再选中这一条。 */
const ISSUES_REQUEST: Readonly<Record<StripRow, (ref: string) => IssuesPageRequest>> = {
  [STRIP_ROW.OFFER]: (ref) => ({ tab: DEFAULT_ISSUE_LIST_VIEW, offerId: ref }),
  [STRIP_ROW.INTAKE]: (ref) => ({ tab: DEFAULT_ISSUE_LIST_VIEW, intakeId: ref }),
  [STRIP_ROW.ISSUE]: (ref) => ({ issueId: ref }),
  [STRIP_ROW.OVERVIEW]: () => ({ tab: DEFAULT_ISSUE_LIST_VIEW }),
};

/**
 * 把这些条目标为已读。通知走铃铛的「打开即已读」（按通知 id 逐条标，和铃铛是同一份状态，失败会
 * 静默重试）；新单没有服务端的已读状态，只在提示条里记下；系统通知那一套的提醒从提示条里拿掉。
 */
export function markStripItemsRead(items: readonly ColleagueStripItem[]): void {
  const notificationIds: string[] = [];
  const intakeIds: string[] = [];
  const osKeys: string[] = [];
  for (const item of items) {
    const { target } = item;
    if (item.notificationId) notificationIds.push(item.notificationId);
    if (target.kind === STRIP_TARGET.ISSUES && target.row === STRIP_ROW.INTAKE) {
      intakeIds.push(target.ref);
    }
    if (target.kind === STRIP_TARGET.NOTICE) osKeys.push(target.ref);
  }
  if (notificationIds.length > 0) void readOnOpen(notificationIds);
  if (intakeIds.length > 0) useColleagueStripStore.getState().markIntakeRead(intakeIds);
  if (osKeys.length > 0) useOsStripStore.getState().remove(osKeys);
}

/**
 * 「查看」：按条目打开同事消息里的这段会话，或待办页里的这一条。打开后这条算已读。
 *
 * 去同事消息时不在这里标已读：面板展开这段会话时会「先标这条通知已读、再拉详情」，这里先标会打乱
 * 这个顺序（同 `shareEntryActions`）。
 */
export function openStripItem(item: ColleagueStripItem): void {
  const { target } = item;
  if (target.kind === STRIP_TARGET.IM) {
    openMessagePanelAt({
      conversationId: toColleagueConversationId(target.ref),
      notificationId: item.notificationId,
    });
    return;
  }
  markStripItemsRead([item]);
  if (target.kind === STRIP_TARGET.NOTICE) {
    // 和点系统通知落到同一处：对话、待办页、远端控制、消息面板。
    activateNotifyTargetLocally(target.notify);
    return;
  }
  useIssuesPageRequestStore.getState().open(ISSUES_REQUEST[target.row](target.ref));
}
