/**
 * Q-314 员工告知变化事件（宿主 → 前端，全窗口广播，对齐稿 §8）：负载同 `content_audit_notice_get`
 * 的返回（ContentAuditNotice 或 null），形状由 `features/messages/content-audit/notice/noticeView.ts` 解析。
 *
 * 不并入 `events.ts` 的 `EVENT.HOST`（那边的行数基线只降不升），订阅走 `listen.ts` 的
 * `listenContentAuditNoticeChanged`，同 `foldersEvents.ts`。
 * 事件名引用宿主生成的 `HOST_EVENT.CONTENT_AUDIT_NOTICE_CHANGED`（规划 d71099b50）。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */
import { HOST_EVENT } from "../generated/ipc_constants";

export const CONTENT_AUDIT_HOST_EVENT = {
  /** 告知的开关、方式、文案或「待确认」变了（含任一端点了「知道了」、换账号、企业关开检测）。 */
  NOTICE_CHANGED: HOST_EVENT.CONTENT_AUDIT_NOTICE_CHANGED,
} as const;
