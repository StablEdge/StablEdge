import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle } from "../../../../shared/ui/icons";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { isLegacySharedKbPath, pickKnowledgeBasePath } from "../../../../platform/dialog";
import { useConfigStore } from "../../../../stores/configStore";
import { SettingsActionButton, SettingsControlRow, SettingsSection } from "../../ui/SettingsRows";
import { KbMigrateDialog } from "./KbMigrateDialog";
import { isNestedKbPath } from "./nestedPath";
import { migrateErrorMessage, migrateResultMessage } from "./migrateMessages";
import { transientSuccess, type TransientInput } from "../../ui/useTransientMessage";

/** 知识库路径展示与更改（可选搬迁数据）。 */
export function KnowledgeBaseSection({
  onResult,
}: {
  onResult: (message: TransientInput) => void;
}) {
  const { t } = useTranslation("settings");
  const config = useConfigStore((s) => s.config);
  const updateKbPath = useConfigStore((s) => s.updateKbPath);
  const loadConfig = useConfigStore((s) => s.loadConfig);
  const [migrating, setMigrating] = useState(false);
  const [pendingPath, setPendingPath] = useState<string | null>(null);

  if (!config) return null;

  const handlePick = async () => {
    try {
      const selected = await pickKnowledgeBasePath({ title: t("storage.kb.pickTitle") });
      // 旧整机共享知识库已停用：前端预拦，宿主保存 / 迁移时同样拒绝。
      if (selected && isLegacySharedKbPath(selected, config.legacySharedKbPath)) {
        onResult(t("storage.kb.legacyRejected", { path: config.legacySharedKbPath }));
        return;
      }
      if (selected && selected !== config.knowledgeBasePath) setPendingPath(selected);
    } catch {
      /* cancelled */
    }
  };

  const handleConfirm = async (migrate: boolean) => {
    const newPath = pendingPath;
    if (!newPath) return;

    // 宿主 `storage_migrate` 会以 `STORAGE_MIGRATE_TARGET_NESTED` 拒绝"目标与源目录
    // 互相嵌套"的自复制拓扑。前端只对 `migrate=true` 分支做字面量前置校验——
    // `migrate=false` 只改 `user_config.knowledge_base_path` 指向，不触发任何复制，
    // 嵌套拓扑本就安全。
    //
    // 命中时**不**关 dialog：dialog 里的「迁移数据」按钮会按同一条判定自动
    // disabled，用户可以直接点「仅更改路径」进入安全路径，无需重新选目录。
    // 这里的 guard 保留作为双保险（按钮 disabled 理论上走不进来，但防御性守住
    // IPC 调用）。
    if (migrate && isNestedKbPath(config.knowledgeBasePath, newPath)) {
      onResult(t("storage.migrate.guardNested"));
      return;
    }

    setPendingPath(null);
    setMigrating(true);
    try {
      const result = await updateKbPath(newPath, migrate);
      // 迁移分支按结果字段拼提示（旧目录改名成的备份、没能收尾的旧目录）；非迁移分支
      // 宿主迁移命令没被调用，直接用本地文案。
      onResult(
        migrate
          ? migrateResultMessage(t, result, t("storage.migrate.done"))
          : transientSuccess(t("storage.migrate.pathUpdated")),
      );
      await loadConfig();
    } catch (e) {
      // 迁移的可预期失败按细分码给文案：经符号链接 / 目录联接解析后才嵌套的目标
      // （前端字面量判定认不出，见 `isNestedKbPath`）由宿主回 `STORAGE_MIGRATE_TARGET_NESTED`，
      // 映射到和字面量嵌套同一类后备文案；目标非空、有对话在跑等各有文案，其余带原因。
      onResult(migrateErrorMessage(t, e));
    } finally {
      setMigrating(false);
    }
  };

  return (
    <>
      {/* 只有一行：不挂与行标题重叠的小节标题，行标题直接写「知识库路径」（12-01）。 */}
      <SettingsSection>
        <SettingsControlRow
          title={t("storage.kb.title")}
          description={
            <span className="truncate" title={config.knowledgeBasePath}>
              {config.knowledgeBasePath}
            </span>
          }
        >
          <SettingsActionButton onClick={() => void handlePick()} disabled={migrating}>
            {migrating ? <RingSpinner size={14} /> : t("storage.kb.change")}
          </SettingsActionButton>
        </SettingsControlRow>
        {config.knowledgeBaseExternal && (
          <p className="mt-2 flex items-start gap-2 text-caption text-warning">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>
              {config.knowledgeBaseAvailability === "available"
                ? t("storage.kb.externalWarning")
                : t("storage.kb.unavailableWarning")}
            </span>
          </p>
        )}
      </SettingsSection>

      {pendingPath && (
        <KbMigrateDialog
          oldPath={config.knowledgeBasePath}
          newPath={pendingPath}
          onCancel={() => setPendingPath(null)}
          onConfirm={(migrate) => void handleConfirm(migrate)}
        />
      )}
    </>
  );
}
