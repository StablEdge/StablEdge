import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { copyText } from "../../../components/Chat/messageText";
import {
  commitPowerPackImport,
  exportPowerPack,
  previewPowerPackImport,
  type PowerPack,
  type PowerPackImportPreview,
} from "../../../platform/powerPack";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { ModalShell } from "../../../shared/ui/ModalShell";
import { PACK_I18N, PACK_I18N_KIND } from "../../chat/power-pack/constants";
import { replacePowerPack } from "../../chat/power-pack/powerPackStore";
import { packMemberKey, usePackCandidates } from "./packCandidates";
import { packErrorText } from "./packErrors";
import { PACK_FILE_TOO_LARGE, pickPackFileText, savePackFile } from "./packTransferFile";

const DIALOG_WIDTH_CLASS = "max-w-lg";
const TEXT_ROWS = 8;
const TEXT_CLASS = `${FIELD_TEXT_INPUT_CLASS} resize-none font-mono text-micro`;
const MEMBER_ROW_CLASS = "flex items-center justify-between gap-2 text-caption";

/** 导出：宿主生成文本，可复制或另存为文件。 */
export function PowerPackExportDialog({ pack, onClose }: { pack: PowerPack; onClose: () => void }) {
  const { t } = useTranslation("skills");
  const [text, setText] = useState("");
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    exportPowerPack(pack.packId).then(
      (built) => !cancelled && setText(built),
      (error: unknown) => !cancelled && setNote(packErrorText(t, error)),
    );
    return () => {
      cancelled = true;
    };
  }, [pack.packId, t]);

  const saveFile = async () => {
    try {
      const saved = await savePackFile(text, pack.name, {
        title: t(`${PACK_I18N}export.saveTitle`),
        filterLabel: t(`${PACK_I18N}file.filter`),
      });
      if (saved) setNote(t(`${PACK_I18N}export.saved`));
    } catch (error) {
      setNote(packErrorText(t, error));
    }
  };

  return (
    <ModalShell
      title={t(`${PACK_I18N}export.title`, { name: pack.name })}
      onClose={onClose}
      maxWidthClass={DIALOG_WIDTH_CLASS}
      footer={
        <>
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.GHOST}
            disabled={!text}
            onClick={() =>
              void copyText(text).then((ok) => ok && setNote(t(`${PACK_I18N}export.copied`)))
            }
          >
            {t(`${PACK_I18N}export.copy`)}
          </ActionButton>
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.PRIMARY}
            disabled={!text}
            onClick={() => void saveFile()}
          >
            {t(`${PACK_I18N}export.save`)}
          </ActionButton>
        </>
      }
    >
      <div className="space-y-2">
        <p className="text-caption text-fg-muted">{t(`${PACK_I18N}export.hint`)}</p>
        <textarea readOnly rows={TEXT_ROWS} value={text} className={TEXT_CLASS} />
        {note && <p className="text-caption text-fg-muted">{note}</p>}
      </div>
    </ModalShell>
  );
}

function ImportPreview({ preview }: { preview: PowerPackImportPreview }) {
  const { t } = useTranslation("skills");
  const { candidates, loading } = usePackCandidates();
  const local = new Set(candidates.map(packMemberKey));
  return (
    <div className="space-y-2 rounded-lg border border-line p-3">
      <p className="text-body font-medium text-fg">{preview.finalName}</p>
      {preview.renamed && (
        <p className="text-micro text-warning">
          {t(`${PACK_I18N}import.renamed`, { name: preview.pack.name })}
        </p>
      )}
      <ul className="space-y-1">
        {preview.pack.members.map((member) => (
          <li key={packMemberKey(member)} className={MEMBER_ROW_CLASS}>
            <span className="min-w-0 truncate text-fg">
              <span className="text-fg-subtle">{t(`${PACK_I18N_KIND}${member.kind}`)} · </span>
              {member.title || member.target}
            </span>
            {!loading && !local.has(packMemberKey(member)) && (
              <span className="shrink-0 text-micro text-warning">
                {t(`${PACK_I18N}member.missing`)}
              </span>
            )}
          </li>
        ))}
      </ul>
      <p className="text-micro text-fg-subtle">{t(`${PACK_I18N}import.noInstall`)}</p>
    </div>
  );
}

/** 导入：粘贴文本或选文件 → 宿主预检（不落库）→ 确认后落库。从不安装任何能力。 */
export function PowerPackImportDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation("skills");
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<PowerPackImportPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // 边打字边预检：只认最后一次的结果，先发后到的旧结果丢掉。
  const seq = useRef(0);

  const check = async (raw: string) => {
    const current = ++seq.current;
    setText(raw);
    setPreview(null);
    setError(null);
    if (!raw.trim()) return;
    try {
      const result = await previewPowerPackImport(raw);
      if (current === seq.current) setPreview(result);
    } catch (err) {
      if (current === seq.current) setError(packErrorText(t, err));
    }
  };

  const pickFile = async () => {
    try {
      const raw = await pickPackFileText({
        title: t(`${PACK_I18N}import.pickTitle`),
        filterLabel: t(`${PACK_I18N}file.filter`),
      });
      if (raw === PACK_FILE_TOO_LARGE) setError(t(`${PACK_I18N}import.tooLarge`));
      else if (raw !== null) await check(raw);
    } catch (err) {
      setError(packErrorText(t, err));
    }
  };

  const commit = async () => {
    if (!preview || busy) return;
    setBusy(true);
    try {
      replacePowerPack(await commitPowerPackImport(text));
      onClose();
    } catch (err) {
      setError(packErrorText(t, err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      title={t(`${PACK_I18N}import.title`)}
      onClose={onClose}
      maxWidthClass={DIALOG_WIDTH_CLASS}
      footer={
        <>
          <ActionButton variant={ACTION_BUTTON_VARIANT.GHOST} onClick={() => void pickFile()}>
            {t(`${PACK_I18N}import.pickFile`)}
          </ActionButton>
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.PRIMARY}
            disabled={!preview || busy}
            onClick={() => void commit()}
          >
            {t(`${PACK_I18N}import.confirm`)}
          </ActionButton>
        </>
      }
    >
      <div className="space-y-3">
        <textarea
          rows={TEXT_ROWS}
          value={text}
          placeholder={t(`${PACK_I18N}import.placeholder`)}
          onChange={(event) => void check(event.target.value)}
          className={TEXT_CLASS}
        />
        {preview && <ImportPreview preview={preview} />}
        {error && (
          <p role="alert" className="text-caption text-danger">
            {error}
          </p>
        )}
      </div>
    </ModalShell>
  );
}
