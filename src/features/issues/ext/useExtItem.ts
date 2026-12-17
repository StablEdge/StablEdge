/**
 * 外部审批详情的数据与决定动作：读 `issue_ext_item_get`，点同意 / 拒绝调 `issue_ext_decide`
 *（via=detail_button）。宿主执行中不发事件，决定结果靠 `latestDecision` 回填：`issue_intake_changed`、
 * `issue_changed` 与本条目的 `issue_ext_decision_changed`（决定出结果，含对话卡片发起的）时重读。
 * 关窗不取消宿主侧的执行。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ExtItemDetail } from "../../../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../../platform/accountScope";
import { EVENT } from "../../../platform/events";
import {
  EXT_DECIDE_VIA,
  issueExtApi,
  type ExtDecision,
  type ExtItemRef,
} from "../../../platform/issueExt";
import { listenHostEvent } from "../../../platform/listen";
import { logger } from "../../../platform/log";
import { viewFromDetail, viewFromError, viewFromResult, type ExtPanelView } from "./extDecideModel";

/** 重读后的右栏：本地刚写的原因、失败屏不被「还没有决定」盖掉；冲突屏只换已有的那个决定。 */
function mergeView(prev: ExtPanelView | null, detail: ExtItemDetail): ExtPanelView {
  const next = viewFromDetail(detail);
  if (!prev) return next;
  if (prev.kind === "conflict") return { kind: "conflict", existing: detail.latestDecision };
  if (next.kind === "choose" && prev.kind !== "running") return prev;
  return next;
}

export function useExtItem({ intakeId, issueId }: ExtItemRef) {
  const [detail, setDetail] = useState<ExtItemDetail | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [view, setView] = useState<ExtPanelView | null>(null);
  const deciding = useRef(false);

  const fetchDetail = useCallback(async (): Promise<ExtItemDetail | null> => {
    const generation = currentAccountScopeGeneration();
    try {
      const next = await issueExtApi.itemGet({ intakeId, issueId });
      if (!isCurrentAccountScopeGeneration(generation)) return null;
      setDetail(next);
      setLoadError(null);
      return next;
    } catch (error: unknown) {
      if (!isCurrentAccountScopeGeneration(generation)) return null;
      logger.warn("[issues] ext item get failed", error);
      setLoadError(error);
      return null;
    }
  }, [intakeId, issueId]);

  const reload = useCallback(async () => {
    const next = await fetchDetail();
    if (next && !deciding.current) setView((prev) => mergeView(prev, next));
  }, [fetchDetail]);

  useEffect(() => {
    void reload();
    const pending = [
      listenHostEvent(EVENT.HOST.ISSUE_INTAKE_CHANGED, () => void reload()),
      listenHostEvent(EVENT.HOST.ISSUE_CHANGED, () => void reload()),
      listenHostEvent(EVENT.HOST.ISSUE_EXT_DECISION_CHANGED, ({ payload }) => {
        const mine =
          (intakeId != null && payload.intake_id === intakeId) ||
          (issueId != null && payload.issue_id === issueId);
        if (mine) void reload();
      }),
    ];
    return () => {
      for (const unlisten of pending) void unlisten.then((fn) => fn());
    };
  }, [reload, intakeId, issueId]);

  const decide = useCallback(
    async (decision: ExtDecision, reason: string | null) => {
      if (deciding.current) return;
      deciding.current = true;
      setView({ kind: "running", decision });
      try {
        const result = await issueExtApi.decide({
          intakeId,
          issueId,
          decision,
          reason,
          via: EXT_DECIDE_VIA.DETAIL_BUTTON,
        });
        setView(viewFromResult(result.state, decision));
      } catch (error: unknown) {
        const failed = viewFromError(error, decision);
        if (failed.kind === "conflict") {
          const next = await fetchDetail();
          setView({ kind: "conflict", existing: next?.latestDecision ?? null });
        } else {
          setView(failed);
        }
      } finally {
        deciding.current = false;
      }
      // 补上谁、何时、从哪里与审计状态（成功后条目会被宿主收起，详情仍可读）。
      const next = await fetchDetail();
      if (next) setView((prev) => (prev?.kind === "succeeded" ? mergeView(prev, next) : prev));
    },
    [intakeId, issueId, fetchDetail],
  );

  return { detail, loadError, view, setView, decide, reload };
}

export type ExtItemController = ReturnType<typeof useExtItem>;
