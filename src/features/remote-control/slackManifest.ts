/**
 * Slack「Create New App → From an app manifest」可直接粘贴的清单。
 *
 * 连接器走 Socket Mode：机器人主动拨出 WebSocket，不需要公网回调地址，所以
 * `socket_mode_enabled` 必须开、`event_subscriptions` 不填 `request_url`。
 * 事件只订阅 @ 与私信；频道普通消息（`message.channels`）不订——那会把整个频道的
 * 聊天都推给桌面端，而远端对话只响应被 @ 的消息。
 */
export const SLACK_BOT_EVENTS = ["app_mention", "message.im"] as const;

/** 收发消息、读私信、收发附件；`channels:history` / `groups:history` 用于在话题里读上下文与附件。 */
export const SLACK_BOT_SCOPES = [
  "app_mentions:read",
  "chat:write",
  "im:history",
  "im:read",
  "files:read",
  "files:write",
  "channels:history",
  "groups:history",
] as const;

const SLACK_APP_NAME = "StablEdge";

export const SLACK_MANIFEST_JSON = JSON.stringify(
  {
    display_information: { name: SLACK_APP_NAME },
    features: {
      app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false },
      bot_user: { display_name: SLACK_APP_NAME, always_online: true },
    },
    oauth_config: { scopes: { bot: SLACK_BOT_SCOPES } },
    settings: {
      event_subscriptions: { bot_events: SLACK_BOT_EVENTS },
      interactivity: { is_enabled: false },
      org_deploy_enabled: false,
      socket_mode_enabled: true,
      token_rotation_enabled: false,
    },
  },
  null,
  2,
);

/** App-Level Token（Socket Mode 用，需 `connections:write`）。与宿主 `secret_shape.rs` 一致。 */
export const SLACK_APP_TOKEN_PREFIX = "xapp-";
/** Bot User OAuth Token。与宿主 `secret_shape.rs` 一致。 */
export const SLACK_BOT_TOKEN_PREFIX = "xoxb-";

export interface SlackTokens {
  appToken: string;
  botToken: string;
}

export function slackTokenValid(value: string, prefix: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith(prefix) && trimmed.length > prefix.length;
}

/**
 * 两个令牌拼成钥匙串里的一份凭据：`{"app_token": ..., "bot_token": ...}`。
 *
 * 任一令牌缺失或前缀不对时返回空串——向导以凭据非空判定「可以下一步」，空串就是
 * 「还没填好」，不会把一份宿主必然拒收的凭据送过去。
 */
export function composeSlackSecret({ appToken, botToken }: SlackTokens): string {
  if (
    !slackTokenValid(appToken, SLACK_APP_TOKEN_PREFIX) ||
    !slackTokenValid(botToken, SLACK_BOT_TOKEN_PREFIX)
  ) {
    return "";
  }
  return JSON.stringify({ app_token: appToken.trim(), bot_token: botToken.trim() });
}
