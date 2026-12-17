import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { savePowerPack, type PowerPack, type PowerPackMember } from "../../../platform/powerPack";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { ModalShell } from "../../../shared/ui/ModalShell";
import {
  PACK_DESCRIPTION_MAX_CHARS,
  PACK_I18N,
  PACK_NAME_MAX_CHARS,
} from "../../chat/power-pack/constants";
import { replacePowerPack } from "../../chat/power-pack/powerPackStore";
import { PackMemberPicker } from "./PackMemberPicker";
import { usePackCandidates } from "./packCandidates";
import { packErrorText } from "./packErrors";

const DIALOG_WIDTH_CLASS = "max-w-xl";
const TEXTAREA_ROWS = 2;

export interface PowerPackEditDialogProps {
  /** null = 新建；可带预填成员（如从 Skill 合集「做成功力包」）。 */
  pack: PowerPack | null;
  initialName?: string;
  initialMembers?: PowerPackMember[];
  onClose: () => void;
  onSaved?: (pack: PowerPack) => void;
}

/**
 * 新建 / 编辑功力包：名字、说明、成员（最多 12 项）。整包覆盖保存，宿主负责查重、校验、版本号加一；
 * 编辑导入的包不改来源，召唤时仍不预先放行 allowed-tools。
 */
export function PowerPackEditDialog({
  pack,
  initialName = "",
  initialMembers = [],
  onClose,
  onSaved,
}: PowerPackEditDialogProps) {
  const { t } = useTranslation("skills");
  const nameId = useId();
  const descriptionId = useId();
  const [name, setName] = useState(pack?.name ?? initialName);
  const [description, setDescription] = useState(pack?.description ?? "");
  const [members, setMembers] = useState<PowerPackMember[]>(pack?.members ?? initialMembers);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { candidates, loading } = usePackCandidates();
  const trimmed = name.trim();
  const canSave = !busy && trimmed.length > 0 && members.length > 0;

  const submit = async () => {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await savePowerPack({
        packId: pack?.packId ?? null,
        name: trimmed,
        icon: pack?.icon ?? null,
        description: description.trim(),
        members,
      });
      replacePowerPack(saved);
      onSaved?.(saved);
      onClose();
    } catch (err) {
      setError(packErrorText(t, err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      title={t(pack ? `${PACK_I18N}edit.titleEdit` : `${PACK_I18N}edit.titleNew`)}
      onClose={onClose}
      maxWidthClass={DIALOG_WIDTH_CLASS}
      footer={
        <>
          <ActionButton variant={ACTION_BUTTON_VARIANT.GHOST} onClick={onClose} disabled={busy}>
            {t("uninstall.cancel")}
          </ActionButton>
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.PRIMARY}
            onClick={() => void submit()}
            disabled={!canSave}
          >
            {t(`${PACK_I18N}edit.save`)}
          </ActionButton>
        </>
      }
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor={nameId} className="text-caption text-fg-muted">
            {t(`${PACK_I18N}edit.name`)}
          </label>
          <input
            id={nameId}
            autoFocus
            value={name}
            maxLength={PACK_NAME_MAX_CHARS}
            placeholder={t(`${PACK_I18N}edit.namePlaceholder`)}
            onChange={(event) => setName(event.target.value)}
            className={FIELD_TEXT_INPUT_CLASS}
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor={descriptionId} className="text-caption text-fg-muted">
            {t(`${PACK_I18N}edit.description`)}
          </label>
          <textarea
            id={descriptionId}
            rows={TEXTAREA_ROWS}
            value={description}
            maxLength={PACK_DESCRIPTION_MAX_CHARS}
            placeholder={t(`${PACK_I18N}edit.descriptionPlaceholder`)}
            onChange={(event) => setDescription(event.target.value)}
            className={`${FIELD_TEXT_INPUT_CLASS} resize-none`}
          />
        </div>
        <PackMemberPicker
          members={members}
          candidates={candidates}
          loading={loading}
          onChange={setMembers}
        />
        <p className="text-micro text-fg-subtle">{t(`${PACK_I18N}edit.hint`)}</p>
        {error && (
          <p role="alert" className="text-caption text-danger">
            {error}
          </p>
        )}
      </div>
    </ModalShell>
  );
}
