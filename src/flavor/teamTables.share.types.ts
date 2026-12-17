/**
 * 同事分享在团队版模块表里的形状（`teamShare` / `teamShareViews`），从 `teamTables.types.ts` 拆出来，
 * 约定同那边：只描述形状，不得 import 被剥目录。调用方照旧从 `teamTables.types` 取。
 */
import type { ComponentType } from "react";
import type { QuestionCardInput } from "../components/Chat/chatCards/questionCardTypes";
import type { RenderTurn, SendMessageOptions } from "../entities/chat/types";
import type { ColleagueNotifyEvent } from "../features/collab/colleague-notify/notifyRules";
import type { SharePage } from "../generated/commands";

/** 派任务 / 任务操作报错里要单独认的同事分享错误码名。 */
export interface TeamShareCodeNames {
  readonly PARTY_INACTIVE: string;
  readonly RECIPIENT_UNAVAILABLE: string;
  readonly NOT_FOUND: string;
  readonly REVOKED: string;
  readonly CONTENT_INVALID: string;
  readonly TOO_LARGE: string;
  readonly RATE_LIMITED: string;
}

/** 一条分享通知在同事条里的样子。 */
export interface TeamShareStripEntry {
  id: string;
  shareUuid: string | null;
  unread: boolean;
  revoked: boolean;
  senderName: string | null;
  /** 通知正文（已脱敏、截断）。 */
  summary: string;
  /** 对应的提醒事件；不进同事条的为 `null`。 */
  event: ColleagueNotifyEvent | null;
}

/**
 * 同事分享的协议、收件箱与同事条（`teamShare`）：Me 没有同事，整块剥掉。
 * 待办里的同事任务、提醒等保留代码从这里取；界面组件另见 `teamShareViews`。
 * 函数用方法写法：团队版实现的参数是更窄的字面量联合。
 */
export interface TeamShare {
  /** 同事分享的语言包命名空间。 */
  i18nNs: string;
  /** 分享链接前缀（`stabledge://share/`）。 */
  deeplinkPrefix: string;
  codeName: TeamShareCodeNames;
  /** 报错码（数字或名字）归一成错误码名，认不出返回 `null`。 */
  normalizeCode(code: unknown): string | null;
  /** 报错码归到哪一类；认不出归 `errorKindGeneric`。 */
  errorKindOf(code: unknown): string;
  errorKindGeneric: string;
  /** 某类报错的语言键（不带命名空间）。 */
  errorI18nKey(kind: string): string;
  /** 任意报错对应的分享错误码（记录用）。 */
  errorCodeOf(error: unknown): string;
  /** 回复一条分享的最大字数。 */
  replyMaxChars: number;
  /** 以本人身份给一条分享发回复（每次新生成幂等键）。 */
  sendReply(reply: { shareUuid: string; body: string; toUserUuid?: string | null }): Promise<void>;
  /** 收件箱分页：首页页号、每页条数、取一页。 */
  inboxFirstPage: number;
  inboxPageSize: number;
  listInbox(page: number): Promise<SharePage>;
  /** 浏览器开发态开了分享模拟数据。 */
  isDevMockEnabled(): boolean;
  /** 把这条分享已了结的通知标已读。 */
  readResolvedNotifications(shareUuid: string): void;
  /** 通知对应的分享 id。 */
  uuidFromNotification(item: unknown): string | null;
  /** 这种通知是不是分享通知。 */
  isNotificationKind(kind: unknown): boolean;
  /** 订阅宿主分享数据变化，返回退订函数。 */
  subscribeHostChanges(onChange: () => void): () => void;
  /** 输入框里带 uuid 的 @ 同事，写进发送参数（`mentionUsers` 由输入框自己取）。 */
  mentionColleagueOptions(el: HTMLElement): Pick<SendMessageOptions, "mentionColleagues">;
  /** 通知若是分享通知，转成同事条要用的样子；不是返回 `null`。 */
  stripEntryOf(entry: unknown, neutralized: boolean): TeamShareStripEntry | null;
  /** 已被中和（另一端已处理）的分享通知 id。 */
  useNeutralizedEntries(): ReadonlySet<string>;
  /** 测试用：清空分享条目状态。 */
  resetEntriesForTest(): void;
}

/** 同事分享的界面（`teamShareViews`）：Me 没有同事，全是空组件。 */
export interface TeamShareViews {
  /** 同事消息独立窗口。 */
  isColleagueImWindow(): boolean;
  ColleagueImWindowShell: ComponentType;
  ColleagueImMainWindowBridge: ComponentType;
  /** 提问卡：确认转发给同事、确认派任务。 */
  AskShareConfirmCard: ComponentType<QuestionCardInput>;
  AskTaskDispatchConfirmCard: ComponentType<QuestionCardInput>;
  /** 气泡上的转发入口和转发状态行。 */
  TurnShareActions: ComponentType<{
    turn: Pick<RenderTurn, "turnId" | "role">;
    threadId?: string | null;
  }>;
  UserTurnShareStatus: ComponentType<{ turn: RenderTurn; threadId?: string | null }>;
  AssistantTurnShareStatus: ComponentType<{ turn: RenderTurn; threadId?: string | null }>;
  /** 对话里的转发选择栏和发送面板。 */
  ColleagueShareThreadHost: ComponentType<{ threadId: string }>;
  /** 待办页：同事派来的任务详情、已拒绝的任务详情。 */
  OfferItemModal: ComponentType<{ onAccepted: (issueId: string) => void }>;
  DeclinedOfferModal: ComponentType;
}
