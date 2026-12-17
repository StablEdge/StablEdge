/**
 * 向导第三步「选仓库」的状态：进到这一步就从平台列出能访问的仓库，选了自动检查权限，
 * 检查通过才能启用。全部走任务同步现有的命令（列目标、校验、保存绑定），不另起一套。
 *
 * 检查结果只认最后一次：连着换了两个仓库，先发出去的那次回来得晚也不会盖掉后一次的结果。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { IssueSyncTargetOption, IssueSyncVerifyResult } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import { useIssueSyncStore } from "../../issues/sync/issueSyncStore";

/** GitHub 的绑定除了仓库没有别的选项。 */
const NO_OPTIONS: Record<string, string> = {};

export interface WizardTargetState {
  target: string;
  /** 平台列出的仓库；`null` 表示还在列，或者没列出来（看 `listFailed`）。 */
  choices: IssueSyncTargetOption[] | null;
  listFailed: boolean;
  verifying: boolean;
  verified: IssueSyncVerifyResult | null;
  /** 校验或保存时出的错（命令本身失败，不是「权限不够」）。 */
  error: unknown;
  saving: boolean;
  /** 选了仓库、检查通过、手上没有进行中的操作。 */
  canEnable: boolean;
  /** 从列表里选的传 `checkNow`：选完就检查。手填的每敲一个字都会变，等用户点「检查」。 */
  pick: (target: string, checkNow: boolean) => void;
  /** 重新从平台列出。 */
  relist: () => void;
  /** 检查现在填的仓库。 */
  verify: () => void;
  /** 换了账号：上一个账号列出的仓库和检查结果都作废，下次进到这一步重新来。 */
  reset: () => void;
  /** 保存并启用同步；成功返回启用的仓库。 */
  enable: () => Promise<string | null>;
}

export function useWizardTarget(
  platform: string,
  initialTarget: string,
  /** 向导走到第三步了才开始列仓库。 */
  active: boolean,
): WizardTargetState {
  const [target, setTarget] = useState(initialTarget);
  const [choices, setChoices] = useState<IssueSyncTargetOption[] | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState<IssueSyncVerifyResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const latestVerify = useRef(0);
  /** 现在填的仓库：进到这一步时要顺手检查它，又不能让每次输入都重新列仓库。 */
  const targetRef = useRef(initialTarget);

  const runVerify = useCallback(
    async (next: string) => {
      const request = ++latestVerify.current;
      const current = () => request === latestVerify.current;
      setVerified(null);
      setError(null);
      const chosen = next.trim();
      if (!chosen) {
        setVerifying(false);
        return;
      }
      setVerifying(true);
      try {
        const result = await useIssueSyncStore.getState().verify(platform, chosen, NO_OPTIONS);
        if (current()) setVerified(result);
      } catch (e: unknown) {
        if (current()) setError(e);
      } finally {
        if (current()) setVerifying(false);
      }
    },
    [platform],
  );

  // 进到这一步（或点了重新列出）：列仓库；已经填着仓库的（预选的、上次同步的），顺手检查一次。
  useEffect(() => {
    if (!active) return;
    let alive = true;
    useIssueSyncStore
      .getState()
      .targets(platform)
      .then(
        (listed) => {
          if (alive) setChoices(listed);
        },
        (e: unknown) => {
          logger.warn("[connect-wizard] 列出仓库失败:", e);
          if (alive) setListFailed(true);
        },
      );
    void runVerify(targetRef.current);
    return () => {
      alive = false;
    };
  }, [active, platform, attempt, runVerify]);

  const pick = (next: string, checkNow: boolean) => {
    targetRef.current = next;
    setTarget(next);
    void runVerify(checkNow ? next : "");
  };

  const clearListing = () => {
    setChoices(null);
    setListFailed(false);
  };

  const relist = () => {
    clearListing();
    setAttempt((count) => count + 1);
  };

  const reset = () => {
    latestVerify.current += 1;
    clearListing();
    setVerified(null);
    setVerifying(false);
    setError(null);
  };

  const enable = async (): Promise<string | null> => {
    const chosen = target.trim();
    setSaving(true);
    setError(null);
    try {
      await useIssueSyncStore
        .getState()
        .saveBinding({ platform, target: chosen, options: NO_OPTIONS, enabled: true });
      return chosen;
    } catch (e: unknown) {
      setError(e);
      return null;
    } finally {
      setSaving(false);
    }
  };

  return {
    target,
    choices,
    listFailed,
    verifying,
    verified,
    error,
    saving,
    canEnable: target.trim().length > 0 && verified?.ok === true && !verifying && !saving,
    pick,
    relist,
    verify: () => void runVerify(target),
    reset,
    enable,
  };
}
