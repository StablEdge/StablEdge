import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "../../shared/ui/icons";
import type { ChannelKind } from "./channelCatalog";
import { SETTINGS_FIELD_CONTROL_CLASS } from "../settings/ui/settingsStyles";
import { SettingsActionButton } from "../settings/ui/SettingsRows";

/** 直接粘贴会话 ID 放行；只对 [`ChannelEntry.manualPeer`] 渠道渲染。 */
export function ManualSessionInput({
  kind,
  pattern,
  existing,
  busy,
  onAdd,
}: {
  kind: ChannelKind;
  pattern: RegExp;
  existing: readonly string[];
  busy: boolean;
  onAdd: (peerId: string) => void;
}) {
  const { t } = useTranslation("kb");
  const [draft, setDraft] = useState("");
  const value = draft.trim();
  const invalid = value.length > 0 && !pattern.test(value);
  const duplicate = existing.includes(value);

  const submit = () => {
    if (!value || invalid || duplicate) return;
    onAdd(value);
    setDraft("");
  };

  return (
    <div className="mt-2">
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={draft}
          spellCheck={false}
          disabled={busy}
          aria-label={t("channel.remoteControl.addSession")}
          placeholder={t("channel.remoteControl.addSessionPlaceholder")}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
          }}
          className={`min-w-0 flex-1 font-mono text-caption ${SETTINGS_FIELD_CONTROL_CLASS}`}
        />
        <SettingsActionButton
          inline
          disabled={busy || !value || invalid || duplicate}
          onClick={submit}
        >
          <Plus size={14} />
          {t("channel.remoteControl.addSession")}
        </SettingsActionButton>
      </div>
      <p className={`mt-1.5 text-caption ${invalid ? "text-danger" : "text-fg-subtle"}`}>
        {invalid
          ? t("channel.remoteControl.addSessionInvalid")
          : duplicate
            ? t("channel.remoteControl.addSessionDuplicate")
            : t(`channel.remoteControl.addSessionHint.${kind}`)}
      </p>
    </div>
  );
}
