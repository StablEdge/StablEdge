import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { GrantCardView, type GrantCardKeys } from "./GrantCardView";
import type { GrantCardProps } from "./grantCardShared";

const LOG_LABEL = "代码托管令牌授权失败";
const TOKEN_GRANT_KEYS: GrantCardKeys = {
  title: "question.tokenGrant.title",
  risk: "question.tokenGrant.risk",
  allow: "question.tokenGrant.allow",
  deny: "question.tokenGrant.deny",
  granted: "question.tokenGrant.granted",
};

/**
 * 代码托管令牌首次注入的授权卡（方案 §13.3）：本对话第一次让命令使用 GH_TOKEN / GITLAB_TOKEN 时出现。
 * 用户允许后调 `secret_env_token_grant` 记在这条对话上，之后不再询问；回传 sidecar 的只有确认标记。
 * SSH 主机授权卡是另一种卡（{@link ./AskRemoteGrantCard}），由 `questionDecisionKinds` 分派。
 */
export function AskTokenGrantCard(props: GrantCardProps) {
  const threadId = props.spec.threadId ?? "";
  return (
    <GrantCardView
      {...props}
      testId="ask-token-grant-card"
      keys={TOKEN_GRANT_KEYS}
      canAllow={!!threadId}
      logLabel={LOG_LABEL}
      onAllow={async () => {
        await invokeCmd(CMD.SECRET_ENV_TOKEN_GRANT, {
          threadId,
          scopeToken: requireAccountScopeToken(),
        });
      }}
    />
  );
}
