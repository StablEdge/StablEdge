/**
 * 设备码登录的结果查询：按宿主给的节奏查，查到「完成」或「失败」就停。弹窗和连接向导共用。
 *
 * 查询只跟着这一次登录（`flowId`）走，不跟着 `onDone` 的引用走：宿主的结果只能取一次，取到时
 * `pollDeviceFlow` 会先把账号写进列表，外层随之重渲染并换了一个 `onDone`。要是这时重起查询，
 * 刚取到的「已完成」就被丢掉，界面停在「等待授权」，下一次查询又只会得到「登录已结束」。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ForgeAccountInfo, ForgeOAuthStart } from "../../../../generated/commands";
import { DEVICE_POLL_MS, pollDeviceFlow } from "../../../git-actions/forgeOnboard";
import type { GitNotice } from "../../../git-actions/gitActionsNotice";

/** 查询间隔的上限（毫秒）：平台要求的间隔再长，界面也不等这么久才查一次宿主。 */
const DEVICE_POLL_MAX_MS = 5_000;
const MS_PER_SECOND = 1_000;

export interface DeviceFlowPolling {
  /** 登录失败的提示；还在等或已成功时为 `null`。 */
  error: GitNotice | null;
  /** 这次登录是否已经有了结果（成功或失败）。没有结果就关闭时要通知宿主取消。 */
  isFinished: () => boolean;
}

export function useDeviceFlowPolling(
  start: ForgeOAuthStart | null,
  /** 登录成功（账号已写入）。 */
  onDone: (account: ForgeAccountInfo) => void,
): DeviceFlowPolling {
  // 失败记在哪一次登录上：换了一次登录（重试）后，上一次的失败自然不再显示。
  const [failure, setFailure] = useState<{ flowId: string; notice: GitNotice } | null>(null);
  const finished = useRef(false);
  /** 最新的 `onDone`：外层每次渲染都可能给一个新函数，不能让它打断进行中的查询。 */
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);

  const flowId = start?.flowId ?? null;
  const intervalSeconds = start?.interval ?? 0;

  useEffect(() => {
    if (flowId === null) return;
    finished.current = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let alive = true;
    const interval = Math.max(
      DEVICE_POLL_MS,
      Math.min(intervalSeconds * MS_PER_SECOND, DEVICE_POLL_MAX_MS),
    );
    const tick = async () => {
      const result = await pollDeviceFlow(flowId);
      if (!alive) return;
      if (result.status === "pending") {
        timer = setTimeout(() => void tick(), interval);
        return;
      }
      finished.current = true;
      if (result.status === "done") onDoneRef.current(result.account);
      else setFailure({ flowId, notice: result.notice });
    };
    timer = setTimeout(() => void tick(), interval);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [flowId, intervalSeconds]);

  const isFinished = useCallback(() => finished.current, []);
  return { error: failure?.flowId === flowId ? failure.notice : null, isFinished };
}
