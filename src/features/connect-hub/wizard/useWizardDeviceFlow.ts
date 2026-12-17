/**
 * 向导里内嵌的设备码登录：点「获取登录代码」开始，代码直接显示在向导里，授权后自动继续。
 *
 * 宿主在后台按平台要求轮询，这里只按节奏取结果（`useDeviceFlowPolling`）。没等到结果就离开
 * （关向导、退回上一步、改用别的办法连上了）要通知宿主取消——由向导在这些动作里显式调
 * `cancel`，不放在卸载清理里：开发模式下组件会被模拟卸载一次，那样刚开始的登录就被取消了。
 */
import { useEffect, useRef, useState } from "react";
import type { ForgeOAuthStart, ForgePlatform } from "../../../generated/commands";
import { cancelDeviceFlow, startDeviceFlow } from "../../git-actions/forgeOnboard";
import type { GitNotice } from "../../git-actions/gitActionsNotice";
import { useDeviceFlowPolling } from "../../settings/tabs/access/useDeviceFlowPolling";

export interface WizardDeviceFlow {
  /** 进行中的登录（界面据此显示代码和验证地址）；没开始或已结束为 `null`。 */
  start: ForgeOAuthStart | null;
  /** 正在向宿主要代码。 */
  starting: boolean;
  /** 要代码失败，或等待授权时失败（过期、被拒绝）。 */
  error: GitNotice | null;
  begin: (platform: ForgePlatform, host: string) => Promise<void>;
  cancel: () => void;
}

export function useWizardDeviceFlow(
  /** 登录成功（账号已写入）。 */
  onDone: () => void,
): WizardDeviceFlow {
  const [start, setStart] = useState<ForgeOAuthStart | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<GitNotice | null>(null);
  /** 每次开始或取消加一：要代码的请求回来时发现不是最新的，说明用户已经走开了。 */
  const latest = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const polling = useDeviceFlowPolling(start, () => {
    setStart(null);
    onDone();
  });

  const cancel = () => {
    latest.current += 1;
    if (start && !polling.isFinished()) cancelDeviceFlow(start.flowId);
    setStart(null);
    setStarting(false);
    setStartError(null);
  };

  const begin = async (platform: ForgePlatform, host: string) => {
    cancel();
    const request = latest.current;
    setStarting(true);
    const result = await startDeviceFlow(platform, host);
    if (request !== latest.current || !mounted.current) {
      // 等代码的工夫用户走开了：这一次登录没人看，别让宿主空等到过期。
      if ("start" in result) cancelDeviceFlow(result.start.flowId);
      return;
    }
    setStarting(false);
    if ("start" in result) setStart(result.start);
    else setStartError(result.notice);
  };

  return { start, starting, error: startError ?? polling.error, begin, cancel };
}
