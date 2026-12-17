/**
 * 订阅派发白名单的变化：宿主在名单写成功或同步域拉到新快照后广播
 * `sync_domain_updated{domain:"dispatch_prefs"}`，只带域名和版本号，不带数据，收到后各自重读。
 *
 * 条目到期不发事件：到期与否由宿主在每次读名单、读执行权限状态时现算。
 */
import { EVENT } from "../../../platform/events";
import { listenHostEvent } from "../../../platform/listen";
import { DISPATCH_PREFS_SYNC_DOMAIN } from "./constants";

/** 返回取消订阅函数。 */
export function subscribeDispatchPrefsChanges(onChange: () => void): () => void {
  const off = listenHostEvent(EVENT.HOST.SYNC_DOMAIN_UPDATED, (event) => {
    if (event.payload.domain === DISPATCH_PREFS_SYNC_DOMAIN) onChange();
  });
  return () => void off.then((unlisten) => unlisten());
}
