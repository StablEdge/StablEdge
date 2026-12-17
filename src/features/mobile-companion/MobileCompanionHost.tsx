import { useEffect } from "react";
import { installMobileBridge } from "./mobileBridge";
import { MobilePairPrompt } from "./MobilePairPrompt";
import { MobileSafetyBanner } from "./MobileSafetyBanner";
import { MobileSafetyKeyPrompt } from "./MobileSafetyKeyPrompt";
import { installThreadAccessScopeSync } from "../thread-access-scope/threadAccessScopeSync";
import { installThreadSafetySync } from "../thread-safety/threadSafetySync";
import { isMainWindow } from "../../platform/windowIdentity";

/**
 * 手机随行在应用外壳里常驻的部分：业务桥（仅主窗口）、配对确认框，以及安全档镜像、对话访问范围镜像的
 * 事件订阅（每个窗口各一份，随账号 `key` 重装）。访问范围与安全档是同一个按钮下的两块，订阅装在一处。
 */
export function MobileCompanionHost() {
  useEffect(() => installMobileBridge(), []);
  useEffect(() => installThreadSafetySync(), []);
  useEffect(() => installThreadAccessScopeSync(), []);
  return (
    <>
      <MobilePairPrompt />
      <MobileSafetyKeyPrompt />
      {isMainWindow() && <MobileSafetyBanner />}
    </>
  );
}
