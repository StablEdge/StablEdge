import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw } from "../../../../shared/ui/icons";
import { useConfigStore } from "../../../../stores/configStore";
import { formatBytes } from "../../../../shared/format/bytes";
import { DangerConfirmDialog } from "../../../../shared/ui/DangerConfirmDialog";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import {
  SettingsActionButton,
  SettingsControlRow,
  SettingsNumberRow,
  SettingsSection,
} from "../../ui/SettingsRows";
import { SettingsStatsGrid } from "../../ui/SettingsStatsGrid";
import { SETTINGS_DANGER_SLOT_BUTTON_CLASS } from "../../ui/settingsStyles";
import { SettingsLearnMore } from "../../ui/SettingsLearnMore";
import { StorageBreakdown } from "./StorageBreakdown";
import { ShadowOrphansCleanup } from "./ShadowOrphansCleanup";
import { reclaimableCount, useShadowOrphans } from "./useShadowOrphans";
import { transientSuccess, type TransientInput } from "../../ui/useTransientMessage";

/** 产出保留天数的可设区间。上界一年，避免手滑输入让清理永远不生效。 */
const RETENTION_MIN_DAYS = 1;
const RETENTION_MAX_DAYS = 365;
const MIB = 1024 * 1024;
const AI_RUNTIME_MIN_MIB = 512;
const AI_RUNTIME_MAX_MIB = 1024 * 1024;

/**
 * 占用概览 + 分项 + 保留天数 + 手动清理入口。
 *
 * **口径**（宿主 `StorageOverview` 是真相源）：「应用数据」是 `user_root` 加插件数据目录，
 * 七个分项相加等于它；知识库是独立目录，单独一行，不要与前者相加。
 * 统计要遍历整个应用目录，结果在 store 里缓存几分钟；「重新统计」强制刷新。
 *
 * **清理是手动的**：宿主没有任何定时器或启动期自动清理，`agent_output_cleanup`
 * 只有这里的按钮会调。文案因此必须写明"手动"，不能让「保留 N 天」被读成
 * "到期自动删"。
 */
/**
 * 设置页按二级页拆开渲染时只取其中一半：`usage` 是统计与分项，`cleanup` 是 AI 运行时预算、
 * 产出保留天数与手动清理。不传时整节照旧。
 */
export type StorageOverviewPart = "usage" | "cleanup";

export function StorageOverviewSection({
  onResult,
  part,
}: {
  onResult: (message: TransientInput) => void;
  part?: StorageOverviewPart;
}) {
  const showUsage = part !== "cleanup";
  const showCleanup = part !== "usage";
  const { t } = useTranslation("settings");
  const config = useConfigStore((s) => s.config);
  const storageOverview = useConfigStore((s) => s.storageOverview);
  const loadStorageOverview = useConfigStore((s) => s.loadStorageOverview);
  const overviewLoading = useConfigStore((s) => s.storageOverviewLoading);
  const cleanupOldOutputs = useConfigStore((s) => s.cleanupOldOutputs);
  const saveConfig = useConfigStore((s) => s.saveConfig);
  const [cleaning, setCleaning] = useState(false);
  const [confirmingCleanup, setConfirmingCleanup] = useState(false);
  // 概览重新统计时，可回收的影子仓库也跟着重数。
  const { orphans, rescan } = useShadowOrphans(storageOverview?.fetchedAtMs ?? 0);

  useEffect(() => {
    void loadStorageOverview();
  }, [loadStorageOverview]);

  const afterOrphansCleaned = () => {
    void rescan();
    void loadStorageOverview({ force: true });
  };

  const retentionDays = config?.outputRetentionDays ?? 0;

  const handleCleanup = async () => {
    setCleaning(true);
    try {
      const result = await cleanupOldOutputs();
      const done = t("storage.cleanup.done", { count: result.deleted_files });
      // 删不掉的日期目录宿主跳过并计数，其余照删：有跳过时按红字提示，不闪成功灰字。
      onResult(
        result.failed_dirs > 0
          ? `${done} ${t("storage.cleanup.skipped", { count: result.failed_dirs })}`
          : transientSuccess(done),
      );
    } catch (e) {
      onResult(t("storage.cleanup.failed", { error: String(e) }));
    } finally {
      setCleaning(false);
      setConfirmingCleanup(false);
    }
  };

  const handleRetentionCommit = async (days: number) => {
    if (!config) return;
    try {
      await saveConfig({ outputRetentionDays: days });
      onResult(transientSuccess(t("storage.retention.saved", { days })));
    } catch (e) {
      onResult(t("storage.retention.saveFailed", { error: String(e) }));
    }
  };

  const handleRuntimeBudgetCommit = async (mib: number) => {
    if (!config) return;
    try {
      await saveConfig({ aiRuntimeBudgetBytes: mib * MIB });
      onResult(
        transientSuccess(t("storage.aiRuntimeBudget.saved", { size: formatBytes(mib * MIB) })),
      );
    } catch (e) {
      onResult(t("storage.aiRuntimeBudget.saveFailed", { error: String(e) }));
    }
  };

  // 「占用」页不再挂与页名同义的「存储概览」，口径收进了解更多；「空间与清理」页不显示统计，
  // 也就不带统计的标题和口径说明（12-01 设置页盘点 #4）。
  return (
    <SettingsSection
      description={
        showUsage ? (
          <>
            {t("storage.overview.desc")}
            <SettingsLearnMore title={t("nav.page.data.usage")}>
              {t("storage.overview.descDetail")}
            </SettingsLearnMore>
          </>
        ) : undefined
      }
    >
      {!showUsage ? null : storageOverview ? (
        <>
          <SettingsStatsGrid
            items={[
              {
                value: storageOverview.conversationsCount,
                label: t("storage.overview.conversations"),
              },
              { value: storageOverview.fileCount, label: t("storage.overview.files") },
              {
                value: formatBytes(storageOverview.totalBytes),
                label: t("storage.overview.appData"),
              },
            ]}
          />
          <StorageBreakdown
            overview={storageOverview}
            worktreesExtra={
              orphans && reclaimableCount(orphans) > 0 ? (
                <ShadowOrphansCleanup
                  orphans={orphans}
                  onResult={onResult}
                  onCleaned={afterOrphansCleaned}
                />
              ) : undefined
            }
          />
          <SettingsControlRow
            title={t("storage.overview.breakdown.kb")}
            description={t("storage.overview.breakdown.kbHint")}
          >
            <span className="text-right font-mono text-body text-fg">
              {formatBytes(storageOverview.knowledgeBaseBytes)}
            </span>
          </SettingsControlRow>
          <SettingsControlRow
            title={t("storage.overview.computedAt", {
              time: new Date(storageOverview.fetchedAtMs).toLocaleTimeString(),
            })}
            description={
              storageOverview.skippedEntries > 0
                ? t("storage.overview.skipped", { count: storageOverview.skippedEntries })
                : undefined
            }
          >
            <SettingsActionButton
              onClick={() => void loadStorageOverview({ force: true })}
              disabled={overviewLoading}
            >
              {overviewLoading ? (
                <RingSpinner size={14} />
              ) : (
                <span className="inline-flex items-center gap-1.5">
                  <RefreshCw size={14} />
                  {t("storage.overview.refresh")}
                </span>
              )}
            </SettingsActionButton>
          </SettingsControlRow>
        </>
      ) : (
        <div className="px-4 py-3.5 text-caption text-fg-subtle">
          {t("storage.overview.loading")}
        </div>
      )}
      {showCleanup && (
        <>
          <SettingsNumberRow
            title={t("storage.aiRuntimeBudget.title")}
            description={t("storage.aiRuntimeBudget.desc")}
            value={Math.round((config?.aiRuntimeBudgetBytes ?? 64 * 1024 * MIB) / MIB)}
            min={AI_RUNTIME_MIN_MIB}
            max={AI_RUNTIME_MAX_MIB}
            disabled={!config}
            onCommit={(mib) => void handleRuntimeBudgetCommit(mib)}
          />
          <SettingsNumberRow
            title={t("storage.retention.title")}
            value={retentionDays}
            min={RETENTION_MIN_DAYS}
            max={RETENTION_MAX_DAYS}
            disabled={!config}
            onCommit={(days) => void handleRetentionCommit(days)}
          />
          <SettingsControlRow
            title={t("storage.cleanup.title")}
            description={t("storage.cleanup.desc", { days: retentionDays })}
          >
            <SettingsActionButton
              className={SETTINGS_DANGER_SLOT_BUTTON_CLASS}
              onClick={() => setConfirmingCleanup(true)}
              disabled={cleaning}
            >
              {cleaning ? <RingSpinner size={14} /> : t("storage.cleanup.action")}
            </SettingsActionButton>
          </SettingsControlRow>
          {confirmingCleanup && (
            <DangerConfirmDialog
              title={t("storage.cleanup.confirm.title")}
              body={t("storage.cleanup.confirm.body", { days: retentionDays })}
              unaffected={t("storage.cleanup.confirm.unaffected")}
              confirmLabel={t("storage.cleanup.confirm.action")}
              busy={cleaning}
              onConfirm={() => void handleCleanup()}
              onCancel={() => setConfirmingCleanup(false)}
            />
          )}
        </>
      )}
    </SettingsSection>
  );
}
