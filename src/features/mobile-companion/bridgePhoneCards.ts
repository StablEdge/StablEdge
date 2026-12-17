/**
 * 手机上确认的两类卡（密钥卡 `bridgeSecret.ts`、同事卡 `bridgeColleague.ts`）的统一入口：手机桥只调这里，
 * 加一类卡不用再改 mobileBridge.ts。两类卡各有一张宿主登记表和一把锁，按 need 属于哪类分发。
 * 同事卡从模块表 `flavor/teamPhoneColleague` 取：StablEdge Me 没有同事卡，只剩密钥卡。
 */
import type { UnlistenFn } from "../../platform/listen";
import { TEAM_PHONE_COLLEAGUE } from "../../flavor/teamPhoneColleague";
import { listenSecretResolved, resetSecretFormsForTest, syncSecretForms } from "./bridgeSecret";
import type { TimedNeed } from "./bridgeTimeout";
import { claimColleagueCard, settleColleagueCard } from "./colleagueCardLock";
import { claimSecretCard, settleSecretCard, type SecretCloseReason } from "./secretCardLock";
import type { MobileNeed } from "./snapshot";

const {
  isColleagueCard,
  listenColleagueConfirmed,
  resetColleagueFormsForTest,
  syncColleagueForms,
} = TEAM_PHONE_COLLEAGUE;

/** 每次推送待处理项后调用：两类卡各自登记新卡、了结离开的卡。 */
export function syncPhoneForms(needs: ReadonlyArray<MobileNeed | TimedNeed>): void {
  syncSecretForms(needs);
  syncColleagueForms(needs);
}

/** 订阅两类卡的「手机已确认」事件；返回一个函数一并退订。 */
export async function listenPhoneCards(resolvedByPhone: Set<string>): Promise<UnlistenFn> {
  const unlistens = await Promise.all([
    listenSecretResolved(resolvedByPhone),
    ...(listenColleagueConfirmed ? [listenColleagueConfirmed(resolvedByPhone)] : []),
  ]);
  return () => unlistens.forEach((unlisten) => unlisten());
}

/** 手机经 `need.resolve` 取消之前抢锁：true = 可以处理；false = 另一台手机正在确认。 */
export function claimPhoneCard(needId: string): Promise<boolean> {
  return isColleagueCard(needId) ? claimColleagueCard(needId) : claimSecretCard(needId);
}

export function settlePhoneCard(needId: string, reason: SecretCloseReason | null): void {
  if (isColleagueCard(needId)) settleColleagueCard(needId, reason);
  else settleSecretCard(needId, reason);
}

/** 测试用：清空两类卡的登记记录。 */
export function resetPhoneFormsForTest(): void {
  resetSecretFormsForTest();
  resetColleagueFormsForTest();
}
