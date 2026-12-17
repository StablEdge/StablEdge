import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { ApplyOutcome, BranchView } from "../../generated/commands";
import { pickDirectoryPath } from "../../platform/dialog";
import { useSubagentBranchStore, type ApplyRequest } from "./subagentBranchStore";

export type IntegrationFollowup =
  | { kind: "override"; branch: string }
  | { kind: "pickRoot" }
  | null;

/** 一个仓库「应用到工作区」的进度、结果文字和需要用户确认的后续操作。 */
export interface IntegrationApplyState {
  busy: boolean;
  message: string | null;
  followup: IntegrationFollowup;
}

export interface IntegrationApplyApi {
  stateOf: (repoKey: string) => IntegrationApplyState;
  apply: (integration: BranchView, request?: ApplyRequest) => Promise<void>;
  pickRoot: (integration: BranchView) => Promise<void>;
}

const IDLE: IntegrationApplyState = { busy: false, message: null, followup: null };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describe(t: TFunction<"chat">, outcome: ApplyOutcome): [string, IntegrationFollowup] {
  switch (outcome.status) {
    case "applied":
      return [t("integration.applied", { count: outcome.files.length }), null];
    case "conflict":
      return [t("integration.conflict", { files: outcome.conflict_files.join(", ") }), null];
    case "workspace_conflict":
      return [t("integration.workspaceConflict", { files: outcome.files.join(", ") }), null];
    case "base_branch_changed":
      return [
        t("integration.baseBranchChanged", {
          base: outcome.base_branch ?? "-",
          current: outcome.current_branch ?? "-",
        }),
        { kind: "override", branch: outcome.current_branch ?? "-" },
      ];
    case "base_root_missing":
      return [t("integration.baseRootMissing", { root: outcome.base_root }), { kind: "pickRoot" }];
  }
}

/**
 * 按仓库记应用状态：多仓库时胶囊泡泡里每个仓库一行，单仓库时操作露在胶囊上，
 * 两处要读写同一份状态，所以从行组件提到停靠条这一层。
 */
export function useIntegrationApply(threadId: string | null): IntegrationApplyApi {
  const { t } = useTranslation("chat");
  const [states, setStates] = useState<Record<string, IntegrationApplyState>>({});

  const patch = useCallback((repoKey: string, next: IntegrationApplyState) => {
    setStates((prev) => ({ ...prev, [repoKey]: next }));
  }, []);

  const apply = useCallback(
    async (integration: BranchView, request: ApplyRequest = {}) => {
      if (!threadId) return;
      const repoKey = integration.repo_key;
      patch(repoKey, { busy: true, message: null, followup: null });
      try {
        const outcome = await useSubagentBranchStore
          .getState()
          .apply(threadId, { ...request, repoKey });
        const [message, followup] = describe(t, outcome);
        patch(repoKey, { busy: false, message, followup });
      } catch (e) {
        patch(repoKey, {
          busy: false,
          message: t("integration.failed", { message: errorText(e) }),
          followup: null,
        });
      }
    },
    [threadId, t, patch],
  );

  const pickRoot = useCallback(
    async (integration: BranchView) => {
      const root = await pickDirectoryPath({ title: t("integration.pickRootTitle") });
      if (root) await apply(integration, { targetRoot: root });
    },
    [t, apply],
  );

  const stateOf = useCallback((repoKey: string) => states[repoKey] ?? IDLE, [states]);
  return { stateOf, apply, pickRoot };
}
