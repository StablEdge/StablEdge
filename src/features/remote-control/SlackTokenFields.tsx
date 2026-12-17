import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RC_INPUT_CLASS } from "./remoteControlStyles";
import {
  SLACK_APP_TOKEN_PREFIX,
  SLACK_BOT_TOKEN_PREFIX,
  composeSlackSecret,
  slackTokenValid,
  type SlackTokens,
} from "./slackManifest";

const TOKEN_FIELDS = [
  { key: "appToken", prefix: SLACK_APP_TOKEN_PREFIX, label: "channel.wizard.slack.appToken" },
  { key: "botToken", prefix: SLACK_BOT_TOKEN_PREFIX, label: "channel.wizard.slack.botToken" },
] as const;

/**
 * Slack 要两个令牌：App-Level Token 开 Socket Mode 长连接，Bot Token 调 Web API 收发消息。
 *
 * 两个输入框各自填，拼成一份 JSON 凭据交给向导；任一不合格时交出空串，向导就停在这一步。
 * 前缀填错（最常见的是把 `xoxp-` 用户令牌贴进来）当场提示，而不是等连接器启动失败。
 */
export function SlackTokenFields({ onSecret }: { onSecret: (secret: string) => void }) {
  const { t } = useTranslation("kb");
  const [tokens, setTokens] = useState<SlackTokens>({ appToken: "", botToken: "" });
  const update = (key: keyof SlackTokens, value: string) => {
    const next = { ...tokens, [key]: value };
    setTokens(next);
    onSecret(composeSlackSecret(next));
  };

  return (
    <>
      {TOKEN_FIELDS.map(({ key, prefix, label }) => {
        const value = tokens[key];
        const wrongPrefix = value.trim().length > 0 && !slackTokenValid(value, prefix);
        return (
          <div key={key} className="mt-3 space-y-1.5">
            <label className="block space-y-1.5">
              <span className="text-caption text-fg-secondary">{t(label)}</span>
              <input
                type="password"
                value={value}
                placeholder={`${prefix}…`}
                aria-invalid={wrongPrefix}
                onChange={(event) => update(key, event.target.value)}
                spellCheck={false}
                className={`${RC_INPUT_CLASS} font-mono`}
              />
            </label>
            {wrongPrefix && (
              <p role="alert" className="text-micro text-danger">
                {t("channel.wizard.slack.prefixHint", { prefix })}
              </p>
            )}
          </div>
        );
      })}
    </>
  );
}
