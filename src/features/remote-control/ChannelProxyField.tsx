import { useTranslation } from "react-i18next";
import { isValidProxyUrl } from "./channelProxy";
import { RC_INPUT_CLASS } from "./remoteControlStyles";

/** 可选的出站代理地址；留空跟随系统代理。只对 `ChannelEntry.proxyField` 渠道渲染。 */
export function ChannelProxyField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation("kb");
  const invalid = !isValidProxyUrl(value);
  return (
    <div className="mt-3 space-y-1.5">
      <label className="block space-y-1.5">
        <span className="text-caption text-fg-secondary">{t("channel.proxy.label")}</span>
        <input
          value={value}
          spellCheck={false}
          placeholder={t("channel.proxy.placeholder")}
          aria-invalid={invalid}
          onChange={(event) => onChange(event.target.value)}
          className={`${RC_INPUT_CLASS} font-mono`}
        />
      </label>
      <p className={`text-caption ${invalid ? "text-danger" : "text-fg-muted"}`}>
        {t(invalid ? "channel.proxy.invalid" : "channel.proxy.hint")}
      </p>
    </div>
  );
}
