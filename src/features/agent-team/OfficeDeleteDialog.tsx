import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2 } from "../../shared/ui/icons";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { TEAM_DANGER_BUTTON_CLASS, TEAM_ICON_SIZE, TEAM_SECONDARY_BUTTON_CLASS } from "./constants";
import { deleteOffice } from "./officeStore";
import { TeamDialog } from "./TeamDialog";
import { useTeamErrorText } from "./teamErrors";

/** 删办公室前确认：群聊与成员在这间办公室里的记忆一起删，删失败时原地显示原因可重试。 */
export function OfficeDeleteDialog({
  threadId,
  title,
  onDeleted,
  onClose,
}: {
  threadId: string;
  title: string;
  onDeleted: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("pages");
  const errorText = useTeamErrorText();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setPending(true);
    setError(null);
    try {
      if (await deleteOffice(threadId)) {
        onDeleted();
        return;
      }
      setError(t("agentTeam.conv.deleteBusy"));
      setPending(false);
    } catch (failure) {
      setError(errorText(failure));
      setPending(false);
    }
  };

  return (
    <TeamDialog
      title={t("agentTeam.conv.deleteTitle", { title })}
      closeLabel={t("agentTeam.common.close")}
      onClose={onClose}
      footer={
        <>
          <span />
          <span className="flex gap-2">
            <button type="button" onClick={onClose} className={TEAM_SECONDARY_BUTTON_CLASS}>
              {t("agentTeam.common.cancel")}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => void confirm()}
              className={TEAM_DANGER_BUTTON_CLASS}
            >
              <Trash2 size={TEAM_ICON_SIZE} />
              {t(error ? "agentTeam.conv.deleteRetry" : "agentTeam.common.delete")}
            </button>
          </span>
        </>
      }
    >
      <p className="text-body text-fg-secondary">{t("agentTeam.conv.deleteBody")}</p>
      <p className="mt-1 text-caption text-fg-muted">{t("agentTeam.conv.deleteKeeps")}</p>
      {error && (
        <div className="mt-3">
          <InlineAlert tone="danger">{error}</InlineAlert>
        </div>
      )}
    </TeamDialog>
  );
}
