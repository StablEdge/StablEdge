import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderOpen, Trash2, Upload } from "../../shared/ui/icons";
import type { KnowledgeFile } from "../../generated/commands";
import { formatDate, getLocale } from "../../i18n";
import { CMD } from "../../platform/commands";
import { pickFilePaths } from "../../platform/dialog";
import { invokeCmd } from "../../platform/invoke";
import { formatBytes } from "../../shared/format/bytes";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import {
  LIBRARY_STATUS,
  TEAM_MICRO_ICON_SIZE,
  TEAM_PRIMARY_BUTTON_CLASS,
  TEAM_SECONDARY_BUTTON_CLASS,
} from "./constants";
import { fileBadge, filterKnowledgeFiles, type RoleKnowledgeState } from "./roleKnowledge";
import { DeleteConfirm, TabSearchBar } from "./RoleTabParts";
import { useTeamErrorText } from "./teamErrors";
import { useKnowledgeDrop } from "./useKnowledgeDrop";

const DAY_OPTIONS: Intl.DateTimeFormatOptions = { month: "numeric", day: "numeric" };

/** 「资料」页签：角色私有资料文件夹的上传（选择或拖入）、按文件名搜、删除、在文件夹中显示。 */
export function RoleKnowledgeTab({
  roleName,
  knowledge,
}: {
  roleName: string;
  knowledge: RoleKnowledgeState;
}) {
  const { t } = useTranslation("pages");
  const errorText = useTeamErrorText();
  const zoneRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const listing = knowledge.listing;

  const act = async (action: () => Promise<unknown>) => {
    setActionError(null);
    try {
      await action();
    } catch (failure) {
      setActionError(errorText(failure));
    }
  };
  const upload = (paths: string[]) => void act(() => knowledge.importPaths(paths));
  const pick = () =>
    void act(async () => {
      const paths = await pickFilePaths({ title: t("agentTeam.knowledge.pick") });
      if (paths?.length) await knowledge.importPaths(paths);
    });
  const remove = (name: string) =>
    void act(async () => {
      await knowledge.remove(name);
      setConfirming(null);
    });
  const reveal = () =>
    listing && void act(() => invokeCmd(CMD.FS_REVEAL_IN_EXPLORER, { path: listing.dir }));
  const over = useKnowledgeDrop(zoneRef, !!listing && !knowledge.importing, upload);

  if (knowledge.status === LIBRARY_STATUS.FAILED) {
    return <InlineAlert tone="danger">{errorText(knowledge.error)}</InlineAlert>;
  }
  if (!listing) return null;
  const shown = filterKnowledgeFiles(listing.files, query);

  return (
    <div className="space-y-3">
      <p className="rounded-lg bg-surface-hover px-3 py-2 text-caption text-fg-muted">
        {t("agentTeam.knowledge.hint", { name: roleName })}
      </p>
      <div
        ref={zoneRef}
        data-fs-dropzone
        className={`rounded-xl border-2 border-dashed px-4 py-4 text-center text-caption text-fg-muted transition-colors ${
          over ? "border-brand-500 bg-brand-500/5" : "border-line"
        }`}
      >
        <span className="font-medium text-fg-secondary">{t("agentTeam.knowledge.drop")}</span>{" "}
        {t("agentTeam.knowledge.or")}{" "}
        <button
          type="button"
          disabled={knowledge.importing}
          onClick={pick}
          className={TEAM_PRIMARY_BUTTON_CLASS}
        >
          <Upload size={TEAM_MICRO_ICON_SIZE} />
          {knowledge.importing ? t("agentTeam.knowledge.importing") : t("agentTeam.knowledge.pick")}
        </button>
        <p className="mt-1.5 text-micro text-fg-subtle">
          {t("agentTeam.knowledge.formats", { size: formatBytes(listing.maxFileBytes) })}
        </p>
      </div>
      {actionError && <InlineAlert tone="danger">{actionError}</InlineAlert>}
      {listing.files.length === 0 ? (
        <p className="py-8 text-center text-caption text-fg-subtle">
          {t("agentTeam.knowledge.empty")}
        </p>
      ) : (
        <>
          <TabSearchBar
            value={query}
            onChange={setQuery}
            label={t("agentTeam.knowledge.search")}
            count={t("agentTeam.knowledge.count", {
              count: listing.files.length,
              max: listing.maxFiles,
              size: formatBytes(listing.totalBytes),
              maxSize: formatBytes(listing.maxTotalBytes),
            })}
          >
            <button type="button" onClick={reveal} className={TEAM_SECONDARY_BUTTON_CLASS}>
              <FolderOpen size={TEAM_MICRO_ICON_SIZE} />
              {t("agentTeam.knowledge.reveal")}
            </button>
          </TabSearchBar>
          <progress
            max={listing.maxTotalBytes}
            value={listing.totalBytes}
            aria-label={t("agentTeam.knowledge.quota")}
            className="h-1 w-full accent-brand-500"
          />
          {query && shown.length === 0 && (
            <p className="py-6 text-center text-caption text-fg-subtle">
              {t("agentTeam.knowledge.noMatch")}
            </p>
          )}
          <ul className="space-y-1.5">
            {shown.map((file) => (
              <KnowledgeRow
                key={file.name}
                file={file}
                confirming={confirming === file.name}
                onAsk={() => setConfirming(file.name)}
                onCancel={() => setConfirming(null)}
                onDelete={() => remove(file.name)}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function KnowledgeRow({
  file,
  confirming,
  onAsk,
  onCancel,
  onDelete,
}: {
  file: KnowledgeFile;
  confirming: boolean;
  onAsk: () => void;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation("pages");
  const meta = `${formatBytes(file.size)} · ${formatDate(new Date(file.modifiedAt), getLocale(), DAY_OPTIONS)}`;
  return (
    <li className="rounded-xl border border-line px-3 py-2 hover:bg-surface-hover">
      <div className="flex items-center gap-2.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface-active text-micro font-semibold text-fg-muted">
          {fileBadge(file.name)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body text-fg">{file.name}</span>
          <span
            className={`block text-micro ${file.readable === false ? "text-warning" : "text-fg-subtle"}`}
          >
            {file.readable === false ? t("agentTeam.knowledge.unreadable", { meta }) : meta}
          </span>
        </span>
        <button
          type="button"
          onClick={onAsk}
          aria-label={t("agentTeam.knowledge.delete")}
          title={t("agentTeam.knowledge.delete")}
          className="rounded-md p-1 text-fg-subtle hover:bg-surface-active hover:text-danger"
        >
          <Trash2 size={TEAM_MICRO_ICON_SIZE} />
        </button>
      </div>
      {confirming && (
        <DeleteConfirm
          text={t("agentTeam.knowledge.confirm")}
          onCancel={onCancel}
          onConfirm={onDelete}
        />
      )}
    </li>
  );
}
