/**
 * 密钥类卡片的宿主锁（docs/手机随行配对方案.md §6.22）：桌面卡片保存 / 删除 / 允许 / 拒绝、手机经
 * `need.resolve` 拒绝之前都先抢这一把锁，抢不到说明手机正在填写或已经写入。
 *
 * 没有手机登记过这张卡时宿主回 `not_armed`，照常处理；命令本身失败也照常处理（锁只防两边重复写，
 * 不是值的安全边界）。这里不收、不传任何值。
 */
import { useState } from "react";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";

/** 卡片了结的原因（与宿主 `close_reason::ALL` 一致）；`null` = 桌面处理失败，把锁放回。 */
export type SecretCloseReason = "answered" | "answered_on_phone" | "expired" | "scope_changed";

/** 提问卡在手机侧的 need id（与 snapshot `NEED_QUESTION` 同前缀）。 */
export const secretNeedId = (questionId: string): string => `q:${questionId}`;

/** 抢锁：true = 可以处理（含没登记）；false = 手机正在填写或已写入，桌面不要再动。 */
export async function claimSecretCard(needId: string): Promise<boolean> {
  try {
    return (await invokeCmd(CMD.MOBILE_SECRET_CLAIM, { needId })) !== "phone";
  } catch (error) {
    logger.warn("[mobile] secret card claim failed", error);
    return true;
  }
}

export function settleSecretCard(needId: string, reason: SecretCloseReason | null): void {
  invokeCmd(CMD.MOBILE_SECRET_SETTLE, { needId, reason }).catch((error) =>
    logger.warn("[mobile] secret card settle failed", error),
  );
}

export type SecretCardLock = {
  phoneBusy: boolean;
  /** 先抢锁；`action` 返回 true（已回答）就关卡，false 就把锁放回。 */
  run: (action: () => Promise<boolean>) => Promise<void>;
  /** 不用写宿主、直接回答的操作（拒绝 / 保留）：抢到锁就回答并关卡。 */
  answer: (reply: () => void) => Promise<void>;
};

/** 桌面卡片用。抢不到锁时 `phoneBusy` 为 true，卡片提示「手机上正在填写」，什么也不做。 */
export function useSecretCardLock(questionId: string): SecretCardLock {
  const [phoneBusy, setPhoneBusy] = useState(false);
  const run = async (action: () => Promise<boolean>) => {
    const needId = secretNeedId(questionId);
    setPhoneBusy(false);
    if (!(await claimSecretCard(needId))) {
      setPhoneBusy(true);
      return;
    }
    let done = false;
    try {
      done = await action();
    } finally {
      settleSecretCard(needId, done ? "answered" : null);
    }
  };
  const answer = (reply: () => void) =>
    run(async () => {
      reply();
      return true;
    });
  return { phoneBusy, run, answer };
}
