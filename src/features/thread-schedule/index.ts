/**
 * 对话定时（前端）给聊天卡片用的入口：`schedule_create` 确认卡。
 * 定时轮在聊天流里的提示条由 `chat/system-turn`（定时来源行与吸顶精简条）统一画，标题与「延迟执行」
 * 取自 `scheduledTurnText`；停靠卡片的定时行（`ScheduleBarSection`）与投递器（`scheduleDeliverer`）
 * 由挂载处直接引用。
 */
export { ScheduleConfirmCard } from "./ScheduleConfirmCard";
export { SCHEDULE_APPROVAL_SCOPE, scheduleApprovalOf } from "./scheduleApproval";
