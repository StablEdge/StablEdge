/**
 * 任务详情「运行命令」一行的数据读写（宿主方案 v2）：查状态、手动设为允许或不允许、恢复默认值。
 *
 * - 每个动作宿主都返回最新状态，这里直接采用，不自己推算；
 * - 结果按任务记：换了任务，上一条任务的状态、错误、进行中标记都不再用；
 * - 查询发出之后又发了别的请求（再查一次或做了动作），这次查询的结果作废，免得旧状态盖掉新状态；
 * - 查询失败只记日志（整行不显示）；动作失败把错误交给界面显示，状态保持原样；
 * - 派发白名单有变化（加入、续期、移出，含别的设备改的）时重查一次：默认值可能跟着变。条目到期不发事件，
 *   要等下一次查询才看得到。
 *
 * `reload` 也用于「重新确认」上级关系：宿主在关系快照没有或已过期时，会在查询里向后端再拉一次。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExecChoice, IssueExecCapState } from "../../../generated/commands";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { subscribeDispatchPrefsChanges } from "../allowlist/dispatchPrefsEvents";
import { EXEC_CHOICE } from "./execCapConstants";
import { execCapRowModel, type ExecCapRowModel } from "./execCapRowModel";

export interface ExecCapStateApi {
  /** 宿主最近一次返回的状态；还没查到或查询失败为 null。 */
  state: IssueExecCapState | null;
  /** 整理好的行数据；这一行不该显示时为 null。 */
  row: ExecCapRowModel | null;
  /** 有动作在进行。 */
  busy: boolean;
  /** 最近一次动作的错误；没有为 null。 */
  error: unknown;
  /** 手动设为允许或不允许。成功返回 true。 */
  choose: (choice: ExecChoice) => Promise<boolean>;
  /** 清除手动值，跟随默认。成功返回 true。 */
  reset: () => Promise<boolean>;
  /** 重查一次。 */
  reload: () => void;
}

/** `target` 为 null 表示清除手动值。 */
async function send(issueId: string, target: ExecChoice | null): Promise<IssueExecCapState> {
  const args = { issueId, scopeToken: requireAccountScopeToken() };
  if (target === EXEC_CHOICE.allow) return invokeCmd(CMD.ISSUE_EXEC_CAP_RELEASE, args);
  if (target === EXEC_CHOICE.deny) return invokeCmd(CMD.ISSUE_EXEC_CAP_REVOKE, args);
  return invokeCmd(CMD.ISSUE_EXEC_CAP_CLEAR, args);
}

export function useExecCapState(issueId: string): ExecCapStateApi {
  const [found, setFound] = useState<{ issueId: string; state: IssueExecCapState } | null>(null);
  const [failed, setFailed] = useState<{ issueId: string; error: unknown } | null>(null);
  const [busyFor, setBusyFor] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  /**
   * 请求序号：查询只在它之后没有别的请求时才采用结果；动作的结果是宿主改完后的状态，直接采用。
   * 动作开始和成功时各进一号：动作进行期间发出的查询（比如白名单刚好变了）可能读到改之前的状态，也作废。
   */
  const latest = useRef(0);
  /** 最近一次查的是哪条任务：动作返回时已经换了任务，结果就不再采用，也不让新任务的查询作废。 */
  const queried = useRef(issueId);

  useEffect(() => {
    queried.current = issueId;
    const mine = ++latest.current;
    invokeCmd(CMD.ISSUE_EXEC_CAP_GET, { issueId })
      .then((next) => {
        if (mine === latest.current) setFound({ issueId, state: next });
      })
      .catch((error: unknown) => {
        logger.warn("[issues] exec cap state unavailable", error);
      });
  }, [issueId, round]);

  useEffect(() => subscribeDispatchPrefsChanges(() => setRound((n) => n + 1)), []);

  const act = useCallback(
    async (target: ExecChoice | null): Promise<boolean> => {
      latest.current += 1;
      setBusyFor(issueId);
      setFailed(null);
      try {
        const next = await send(issueId, target);
        if (queried.current === issueId) {
          latest.current += 1;
          setFound({ issueId, state: next });
        }
        return true;
      } catch (error) {
        setFailed({ issueId, error });
        return false;
      } finally {
        setBusyFor((current) => (current === issueId ? null : current));
      }
    },
    [issueId],
  );

  const choose = useCallback((choice: ExecChoice) => act(choice), [act]);
  const reset = useCallback(() => act(null), [act]);
  const reload = useCallback(() => setRound((n) => n + 1), []);

  const state = found && found.issueId === issueId ? found.state : null;
  const row = useMemo(() => execCapRowModel(state), [state]);
  return {
    state,
    row,
    busy: busyFor === issueId,
    error: failed && failed.issueId === issueId ? failed.error : null,
    choose,
    reset,
    reload,
  };
}
