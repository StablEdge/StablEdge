import { Server } from "../../../shared/ui/icons";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CHAT_BUTTON_ICON_SIZE } from "../../../features/chat/surface/chatSurfaceStyles";
import { GrantCardView, type GrantCardKeys } from "./GrantCardView";
import type { GrantCardProps } from "./grantCardShared";

const LOG_LABEL = "SSH 主机密钥授权失败";
const REMOTE_GRANT_KEYS: GrantCardKeys = {
  title: "question.remoteGrant.title",
  risk: "question.remoteGrant.risk",
  allow: "question.remoteGrant.allow",
  deny: "question.remoteGrant.deny",
  granted: "question.remoteGrant.granted",
};

/**
 * SSH 主机首次接收密钥的授权卡（0.4.5 §二十三）：agent 第一次把密钥变量用在某台 SSH 主机的命令上时出现。
 * 用户允许后调 `secret_env_remote_grant` 记录这台主机并把这些变量加入它的白名单；之后同一主机、
 * 白名单内的变量不再询问。回传 sidecar 的只有确认标记。
 */
export function AskRemoteGrantCard(props: GrantCardProps) {
  const { spec } = props;
  const names = spec.names ?? [];
  const profileId = spec.profileId ?? "";

  return (
    <GrantCardView
      {...props}
      testId="ask-remote-grant-card"
      keys={REMOTE_GRANT_KEYS}
      canAllow={!!profileId && names.length > 0}
      logLabel={LOG_LABEL}
      onAllow={async () => {
        await invokeCmd(CMD.SECRET_ENV_REMOTE_GRANT, {
          profileId,
          names,
          scopeToken: requireAccountScopeToken(),
        });
      }}
      detail={
        spec.host ? (
          <div className="flex items-center gap-1.5 text-body text-fg-secondary">
            <Server size={CHAT_BUTTON_ICON_SIZE} className="shrink-0" />
            <span className="font-mono" data-testid="remote-grant-host">
              {spec.host}
            </span>
          </div>
        ) : null
      }
    />
  );
}
