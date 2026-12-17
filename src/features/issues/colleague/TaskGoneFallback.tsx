/**
 * 消息中心打开一条 share、UB 回「不存在」时（Q278）：先问宿主本机有没有这条派任务的映射
 * （`issue_colleague_task_action` 的只读动作 `lookup`，不连 UB），有映射就说「这条任务在对方那边已不存在」，
 * 否则照旧显示 `fallback`（通用的「不存在」）。查询中、查询失败一律显示 `fallback`。
 */
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { ISSUE_I18N_NS } from "../constants";
import { ASSIGNEE_ACTION, ASSIGNEE_KEY, ASSIGNEE_TEST_ID } from "./taskActionConstants";

export interface TaskGoneFallbackProps {
  shareUuid: string;
  fallback: ReactNode;
}

export function TaskGoneFallback({ shareUuid, fallback }: TaskGoneFallbackProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [mapped, setMapped] = useState<{ shareUuid: string; hit: boolean } | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.resolve()
      .then(() =>
        invokeCmd(CMD.ISSUE_COLLEAGUE_TASK_ACTION, {
          input: { shareUuid, action: ASSIGNEE_ACTION.lookup, text: null },
          scopeToken: requireAccountScopeToken(),
        }),
      )
      .then((result) => {
        if (alive) setMapped({ shareUuid, hit: result.issue !== null });
      })
      .catch((error: unknown) => {
        logger.warn("[issues] colleague task gone lookup failed", error);
      });
    return () => {
      alive = false;
    };
  }, [shareUuid]);

  if (!mapped || mapped.shareUuid !== shareUuid || !mapped.hit) return <>{fallback}</>;
  return (
    <InlineAlert tone="neutral">
      <span data-testid={ASSIGNEE_TEST_ID.gone}>{t(ASSIGNEE_KEY.gone)}</span>
    </InlineAlert>
  );
}
