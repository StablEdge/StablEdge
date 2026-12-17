/**
 * 任务详情操作区的状态（详情稿 v13）：哪个操作的输入框开着、填的内容、提交中和失败。
 * 不用填内容的操作点了直接做；要填的先展开输入框，确认时才发。删除 / 恢复 / 私密也走这里的
 * `runTodo`，失败提示和其余操作显示在同一处。
 */
import { useCallback, useState } from "react";
import type { IssueDetail, Outcome } from "../../../generated/commands";
import { colleagueInfoOf } from "../colleague/kindGuards";
import { ASSIGNEE_ACTION } from "../colleague/taskActionConstants";
import { useAssigneeTaskAction, type AssigneeTaskAction } from "../colleague/useAssigneeTaskAction";
import { CLOSE_OUTCOMES } from "../constants";
import { useIssuesStore } from "../issuesStore";
import { todoInfoOf } from "../todoInfo";
import {
  DETAIL_ACTION,
  detailActionSpecs,
  type DetailAction,
  type DetailActionSpec,
} from "./detailActionLogic";
import { deliveryNote } from "./detailLogic";

type StoreAction = Exclude<DetailAction, typeof DETAIL_ACTION.submit>;

export interface DetailActions {
  specs: DetailActionSpec[];
  /** 输入框开着的那个操作；状态变了、这个操作已经不能做时自动收起。 */
  open: DetailActionSpec | null;
  text: string;
  setText: (text: string) => void;
  outcome: Outcome;
  setOutcome: (outcome: Outcome) => void;
  busy: boolean;
  /** 本机操作失败的原始错误；派任务动作的失败在 `colleague.error`。 */
  error: unknown;
  /** 同事派来的任务的动作（开始做 / 撤回开始 / 交回）。 */
  colleague: AssigneeTaskAction;
  trigger: (spec: DetailActionSpec) => void;
  confirm: () => void;
  cancel: () => void;
  runTodo: (action: () => Promise<void>) => void;
}

export function useDetailActions(detail: IssueDetail): DetailActions {
  const { issue } = detail;
  const specs = detailActionSpecs(issue, todoInfoOf(detail)?.readOnly === true);
  const [openAction, setOpenAction] = useState<DetailAction | null>(null);
  const [text, setText] = useState("");
  const [outcome, setOutcome] = useState<Outcome>(CLOSE_OUTCOMES[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const refresh = useCallback(() => void useIssuesStore.getState().refresh(), []);
  const colleague = useAssigneeTaskAction(colleagueInfoOf(issue)?.shareUuid ?? "", refresh);
  const open = specs.find((spec) => spec.action === openAction && spec.form !== null) ?? null;

  const closeForm = () => {
    setOpenAction(null);
    setText("");
  };
  const run = async (action: () => Promise<void>, done?: () => void) => {
    setBusy(true);
    setError(null);
    colleague.clearError();
    try {
      await action();
      done?.();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const perform = (action: StoreAction): Promise<void> => {
    const store = useIssuesStore.getState();
    const handlers: Readonly<Record<StoreAction, () => Promise<void>>> = {
      stop: () => store.stop(issue.id, text),
      close: () => store.close(issue.id, outcome, text),
      selfStop: () => store.selfStop(issue.id),
      selfStart: () => store.selfStart(issue.id),
      reply: () => store.reply(issue.id, text),
      resume: () => store.resume(issue.id, text),
      retry: () => store.retryDelivery(issue.id),
      deny: () => store.decideEscalation(issue.id, false),
      reject: () => store.review(issue.id, false, text),
      approve: () => store.decideEscalation(issue.id, true),
      accept: () => store.review(issue.id, true, ""),
    };
    return handlers[action]();
  };
  const submit = async () => {
    setError(null);
    const result = await colleague.run(ASSIGNEE_ACTION.submit, text);
    if (result) closeForm();
  };

  return {
    specs,
    open,
    text,
    setText,
    outcome,
    setOutcome,
    busy: busy || colleague.busy,
    error,
    colleague,
    trigger: (spec) => {
      if (spec.form) {
        setError(null);
        colleague.clearError();
        setOpenAction(spec.action);
        const prefill = spec.form.prefill ? (deliveryNote(detail)?.text ?? "") : "";
        setText(spec.form.maxChars ? prefill.slice(0, spec.form.maxChars) : prefill);
      } else if (spec.action !== DETAIL_ACTION.submit) {
        const action = spec.action;
        void run(() => perform(action));
      }
    },
    confirm: () => {
      if (!open) return;
      if (open.action === DETAIL_ACTION.submit) {
        void submit();
        return;
      }
      const action = open.action;
      void run(() => perform(action), closeForm);
    },
    cancel: () => {
      closeForm();
      setError(null);
      colleague.clearError();
    },
    runTodo: (action) => void run(action),
  };
}
