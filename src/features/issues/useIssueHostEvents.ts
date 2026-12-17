import { useEffect } from "react";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import {
  accountScopeReadyForRefresh as scopeReadyForRefresh,
  useRefreshOnAccountScope,
} from "../../stores/accountScopeRefresh";
import { TEAM_SHARE } from "../../flavor/teamShare";
import { subscribeAllowlistUpdates } from "./allowlist/allowlistStore";
import { syncColleagueTasksOnChange } from "./colleague/colleagueSync";
import { OFFER_REFRESH, type OfferRefreshMode } from "./colleague/pendingOffersConstants";
import { usePendingOffersStore } from "./colleague/pendingOffersStore";
import { useIntakeStore } from "./intake/intakeStore";
import { installIssueDeliverer } from "./issueDeliverer";
import { useIssuesStore } from "./issuesStore";
import { usePendingQuestionsStore } from "./questions/pendingQuestionsStore";
import { useWritebackStore } from "./writeback/writebackStore";

function refreshAccountScopedStores(): void {
  void useIssuesStore.getState().refresh();
  void useIntakeStore.getState().refresh();
  void useWritebackStore.getState().refresh();
  void usePendingQuestionsStore.getState().refresh();
  void usePendingOffersStore.getState().refresh();
}

/** 退出途中、还没登录时不拉（收件箱要账号令牌）。 */
function refreshPendingOffers(mode: OfferRefreshMode): void {
  if (scopeReadyForRefresh()) void usePendingOffersStore.getState().refresh(mode);
}

/**
 * 任务宿主事件桥：装上投递器；宿主写完任务广播 `ISSUE_CHANGED` 时重读列表、收件箱计数、
 * 已打开的详情与回写状态；外部任务准入广播 `ISSUE_INTAKE_CHANGED` 时重读待接入列表。全局挂载（不依赖
 * 任务页是否打开），投递、收件箱与待接入计数才不会停。问题表广播 `THREAD_QUESTION_CHANGED`
 * 时重读跨对话待答汇总（「等你回答」组与角标，Q175 ②）。`ISSUE_CHANGED` 后若有在途的派任务（派出或接收），
 * 节流拉一次远端状态（Q175-D6，开关关着不调用）。同事转发的同步域有变化（新派来、对方撤回）或
 * `ISSUE_CHANGED`（刚接受）时重读「同事派来待接受的任务」（Q-135，待接入组与角标）：同步域变化按需翻整个
 * 收件箱，`ISSUE_CHANGED` 很频繁（Agent 干活时一直在发），只读第一页（Q-157）。派发白名单的同步域有变化时
 * 重读名单（只在有人读过名单之后，见 `allowlist/allowlistStore`）。
 *
 * 这个 hook 挂在不随账号重挂的外层壳上，所以首读不能只放在挂载时：登录 / 换号后
 * （scopeRevision 或登录态变了、新令牌已装好）统一重读这几个 store（Q297）。各 store 自己按
 * generation 丢弃旧账号晚到的结果。
 */
export function useIssueHostEvents(): void {
  useEffect(() => {
    const offDeliverer = installIssueDeliverer();
    const off = listenHostEvent(EVENT.HOST.ISSUE_CHANGED, () => {
      void useIssuesStore
        .getState()
        .refresh()
        .then(() => syncColleagueTasksOnChange(useIssuesStore.getState().issues));
      void useWritebackStore.getState().refresh();
      refreshPendingOffers(OFFER_REFRESH.FIRST_PAGE);
    });
    const offShares = TEAM_SHARE.subscribeHostChanges(() =>
      refreshPendingOffers(OFFER_REFRESH.AUTO),
    );
    const offAllowlist = subscribeAllowlistUpdates(scopeReadyForRefresh);
    const offIntake = listenHostEvent(EVENT.HOST.ISSUE_INTAKE_CHANGED, () => {
      void useIntakeStore.getState().refresh();
    });
    const offQuestions = listenHostEvent(EVENT.HOST.THREAD_QUESTION_CHANGED, () => {
      void usePendingQuestionsStore.getState().refresh();
    });
    return () => {
      offDeliverer();
      offShares();
      offAllowlist();
      void offQuestions.then((unlisten) => unlisten());
      void off.then((unlisten) => unlisten());
      void offIntake.then((unlisten) => unlisten());
    };
  }, []);

  // 登录 / 换号后重读；Me 不走登录，等令牌装好读一次（P-027，见 accountScopeRefresh）。
  useRefreshOnAccountScope(refreshAccountScopedStores, "issues");
}
