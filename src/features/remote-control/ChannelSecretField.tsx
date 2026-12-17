import { useId } from "react";
import { useTranslation } from "react-i18next";
import { AutoGrowTextarea } from "../../shared/ui/AutoGrowTextarea";
import { SecretInput } from "../../shared/ui/SecretInput";
import { CHANNEL_CATALOG, type ChannelKind } from "./channelCatalog";
import { channelSecretInvalid } from "./channelSecret";
import { RC_INPUT_CLASS, RC_LONG_INPUT_CLASS } from "./remoteControlStyles";
import { SlackTokenFields } from "./SlackTokenFields";

/** 地址的格式示意，不随语言变。 */
const URL_PLACEHOLDER = "https://";

export interface ChannelSecretFieldProps {
  kind: ChannelKind;
  secret: string;
  onSecret: (value: string) => void;
}

/**
 * 向导里的凭据输入。
 *
 * 多数渠道是一串不透明的 token：密码框，可点眼睛看一眼贴得对不对。要两枚令牌的渠道（Slack）
 * 换成分开的两个框，由它自己拼成一份凭据交上来。凭据本身是地址的渠道（`secretIsUrl`，Webhook）
 * 明文显示、整串折行可读，格式不对当场标红——向导只认 [`channelSecretReady`]，不需要知道它长什么样。
 */
export function ChannelSecretField({ kind, secret, onSecret }: ChannelSecretFieldProps) {
  const { t } = useTranslation("kb");
  const id = useId();
  if (kind === "slack") return <SlackTokenFields onSecret={onSecret} />;
  const entry = CHANNEL_CATALOG.find((item) => item.kind === kind);
  return (
    <div className="mt-3 space-y-1.5">
      <label htmlFor={id} className="block text-caption text-fg-secondary">
        {t(`channel.wizard.secretLabel.${kind}`)}
      </label>
      {entry?.secretIsUrl ? (
        <ChannelSecretUrlInput
          id={id}
          value={secret}
          onValue={onSecret}
          invalid={channelSecretInvalid(entry, secret)}
        />
      ) : (
        <SecretInput
          id={id}
          value={secret}
          onChange={(event) => onSecret(event.target.value)}
          spellCheck={false}
          className={`${RC_INPUT_CLASS} font-mono`}
        />
      )}
    </div>
  );
}

export interface ChannelSecretUrlInputProps {
  value: string;
  onValue: (value: string) => void;
  invalid: boolean;
  id?: string;
  ariaLabel?: string;
  placeholder?: string;
}

/** 地址型凭据：单行（不收换行）、明文、随长度折行长高；格式不对时标红并写出原因。 */
export function ChannelSecretUrlInput({
  value,
  onValue,
  invalid,
  id,
  ariaLabel,
  placeholder,
}: ChannelSecretUrlInputProps) {
  const { t } = useTranslation("kb");
  const errorId = useId();
  return (
    <>
      <AutoGrowTextarea
        id={id}
        singleLine
        value={value}
        onValueChange={onValue}
        spellCheck={false}
        autoComplete="off"
        aria-label={ariaLabel}
        placeholder={placeholder ?? URL_PLACEHOLDER}
        aria-invalid={invalid}
        aria-describedby={invalid ? errorId : undefined}
        className={RC_LONG_INPUT_CLASS}
      />
      {invalid && (
        <p id={errorId} className="text-caption text-danger">
          {t("channel.wizard.webhookUrlInvalid")}
        </p>
      )}
    </>
  );
}
