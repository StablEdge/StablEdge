/**
 * 同事卡（转发确认 / 派待办确认）的宿主锁（同事三线接口 §6）：桌面卡片发送 / 派出 / 取消、手机经
 * `need.resolve` 取消之前都先抢这一把锁，抢不到说明手机正在确认。
 *
 * 规则与密钥卡 `secretCardLock.ts` 相同：没有手机登记过这张卡时宿主回 `not_armed`，照常处理；
 * 命令本身失败也照常处理（锁只防两边重复发送）。
 */
import { useCallback, useState } from "react";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { secretNeedId, type SecretCloseReason } from "./secretCardLock";

/** 了结原因与密钥卡同一组（宿主 `close_reason::ALL`）；`null` = 处理失败，把锁放回。 */
export type ColleagueCloseReason = SecretCloseReason;

/** 提问卡在手机侧的 need id（与密钥卡同前缀）。用到时才取：模块加载时不读 `secretCardLock` 的导出。 */
export const colleagueNeedId = (questionId: string): string => secretNeedId(questionId);

/** 抢锁：true = 可以处理（含没登记）；false = 手机正在确认，桌面不要再动。 */
export async function claimColleagueCard(needId: string): Promise<boolean> {
  try {
    return (await invokeCmd(CMD.MOBILE_COLLEAGUE_CLAIM, { needId })) !== "phone";
  } catch (error) {
    logger.warn("[mobile] colleague card claim failed", error);
    return true;
  }
}

export function settleColleagueCard(needId: string, reason: ColleagueCloseReason | null): void {
  invokeCmd(CMD.MOBILE_COLLEAGUE_SETTLE, { needId, reason }).catch((error) =>
    logger.warn("[mobile] colleague card settle failed", error),
  );
}

export type ColleagueCardLock = {
  phoneBusy: boolean;
  /** 先抢锁；`action` 返回 true（已作答）就关卡，false 就把锁放回。抢不到返回 false。 */
  run: (action: () => Promise<boolean>) => Promise<boolean>;
};

/** 桌面卡片用。抢不到锁时 `phoneBusy` 为 true，卡片提示「手机上正在处理」，什么也不做。 */
export function useColleagueCardLock(questionId: string): ColleagueCardLock {
  const [phoneBusy, setPhoneBusy] = useState(false);
  const run = useCallback(
    async (action: () => Promise<boolean>) => {
      const needId = colleagueNeedId(questionId);
      setPhoneBusy(false);
      if (!(await claimColleagueCard(needId))) {
        setPhoneBusy(true);
        return false;
      }
      let done = false;
      try {
        done = await action();
      } finally {
        settleColleagueCard(needId, done ? "answered" : null);
      }
      return done;
    },
    [questionId],
  );
  return { phoneBusy, run };
}
