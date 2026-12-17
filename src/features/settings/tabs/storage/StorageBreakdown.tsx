import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { StorageOverview } from "../../../../stores/configStore";
import { formatBytes } from "../../../../shared/format/bytes";
import { SettingsControlRow } from "../../ui/SettingsRows";
import { formatShare, storageParts, type StoragePart } from "./storageParts";

export type StorageBreakdownProps = {
  overview: StorageOverview;
  /** 「子代理沙箱」一项下的附加内容（可回收的无主影子仓库与清理入口）。 */
  worktreesExtra?: ReactNode;
};

/** 占比条：各分项按字节宽度并排，太小的分项宽度为 0 也不影响下方列表。 */
function ShareBar({ parts }: { parts: StoragePart[] }) {
  const { t } = useTranslation("settings");
  return (
    <div className="border-b border-line px-4 py-3">
      <div
        className="flex h-2 w-full overflow-hidden rounded-full bg-surface-hover"
        role="img"
        aria-label={t("storage.overview.shareBar")}
      >
        {parts
          .filter((part) => part.share > 0)
          .map((part) => (
            <div
              key={part.id}
              data-part={part.id}
              className={part.swatchClass}
              style={{ width: `${part.share * 100}%` }}
            />
          ))}
      </div>
    </div>
  );
}

function PartTitle({ part }: { part: StoragePart }) {
  const { t } = useTranslation("settings");
  return (
    <span className="inline-flex items-center gap-2">
      <span
        aria-hidden
        className={`inline-block h-2 w-2 shrink-0 rounded-full ${part.swatchClass}`}
      />
      {t(`storage.overview.part.${part.id}`)}
    </span>
  );
}

/**
 * 「应用数据」的分项：一条占比条加七行（色块、名称、说明、大小与占比）。
 * 七项两两不相交、相加等于总量（宿主口径），所以这里直接展示，不做减法。
 */
export function StorageBreakdown({ overview, worktreesExtra }: StorageBreakdownProps) {
  const { t } = useTranslation("settings");
  const parts = storageParts(overview);
  const hint = (part: StoragePart) =>
    part.id === "worktrees"
      ? t("storage.overview.partHint.worktrees", {
          size: formatBytes(overview.worktreesGitBytes),
        })
      : t(`storage.overview.partHint.${part.id}`);
  return (
    <>
      <ShareBar parts={parts} />
      {parts.map((part) => (
        <SettingsControlRow
          key={part.id}
          title={<PartTitle part={part} />}
          description={hint(part)}
          hint={part.id === "worktrees" ? worktreesExtra : undefined}
        >
          <span className="text-right font-mono text-body text-fg">
            {formatBytes(part.bytes)}
            <span className="ml-2 text-caption text-fg-subtle">
              {t("storage.overview.share", { value: formatShare(part.share) })}
            </span>
          </span>
        </SettingsControlRow>
      ))}
    </>
  );
}
