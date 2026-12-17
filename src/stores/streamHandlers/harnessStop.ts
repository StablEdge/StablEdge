/**
 * Complex 续跑卡「暂停 / 中断」的合并规则（五十六）。
 *
 * 加载对话时 sidecar 只给活动计划、不知道上一轮怎么结束，默认「暂停」；方案段里落盘的
 * 真实中断信号更确切，刷新 projection 时只升级、不降级：
 * - 上一轮收尾时记成了「中断」（出错 / 用户停止）；
 * - 落盘的 `interrupted` 仍是 false：发送时会清掉它、流收尾才置回 true，没置回说明那一轮
 *   没走到 done / error（应用中途退出），同样算中断。
 */
import { HARNESS_STOP_KIND, type HarnessResumeProjection } from "../../entities/chat/types";

export function mergeStopKind(
  stored: HarnessResumeProjection | undefined,
  projection: HarnessResumeProjection,
): HarnessResumeProjection {
  if (!projection.interrupted || !stored) return projection;
  const storedInterrupted =
    stored.interrupted === false || stored.stopKind === HARNESS_STOP_KIND.INTERRUPTED;
  return storedInterrupted
    ? { ...projection, stopKind: HARNESS_STOP_KIND.INTERRUPTED }
    : projection;
}
