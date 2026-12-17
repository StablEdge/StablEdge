import { useTranslation } from "react-i18next";
import { ArrowRightLeft } from "../../../../shared/ui/icons";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../../shared/ui/AppModal";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { isNestedKbPath } from "./nestedPath";

/**
 * 更改知识库路径的二次确认：搬迁数据 / 仅改指向 / 取消。
 *
 * **评审 Round 2 补丁 v3**：`isNestedKbPath` 是**字面量层快速提示**，不解析
 * symlink / junction（见其 JSDoc）。命中字面量嵌套时 disable「迁移数据」按钮 +
 * 显示警告给用户直观反馈；**未命中**不保证 alias 路径安全——宿主
 * `is_nested_migration` 会在 `storage_migrate` IPC 返回时最终拒绝
 * （`STORAGE_MIGRATE_TARGET_NESTED`），调用方的 catch 侧把这个码映射成"别名解析后嵌套…"
 * 同一条后备文案，保证两条命中路径给到用户的引导一致，不退化成通用「失败: …」。
 * 前端和宿主的判定层级**故意不一致**：前端只负责零成本的明显场景，宿主负责真正
 * 的 alias 解析。
 */
export function KbMigrateDialog({
  oldPath,
  newPath,
  onCancel,
  onConfirm,
}: {
  oldPath: string;
  newPath: string;
  onCancel: () => void;
  onConfirm: (migrate: boolean) => void;
}) {
  const { t } = useTranslation("settings");
  const lexicallyNested = isNestedKbPath(oldPath, newPath);

  return (
    <AppModal variant="form" onClose={onCancel}>
      <AppModalHeader
        title={t("storage.migrate.dialogTitle")}
        closeLabel={t("storage.migrate.cancel")}
        icon={<ArrowRightLeft size={18} />}
      />
      <AppModalBody>
        <div className="mb-5 space-y-2">
          <div className="text-caption text-fg-muted">
            <span className="font-medium">{t("storage.migrate.oldPath")}</span>
            {oldPath}
          </div>
          <div className="flex items-center gap-1 text-fg-subtle">
            <ArrowRightLeft size={12} />
          </div>
          <div className="text-caption text-fg-muted">
            <span className="font-medium">{t("storage.migrate.newPath")}</span>
            {newPath}
          </div>
        </div>
        {lexicallyNested && (
          <InlineAlert tone="warning" className="mb-4">
            {t("storage.migrate.nestedWarning")}
          </InlineAlert>
        )}
        <p className="text-body text-fg-muted">{t("storage.migrate.prompt")}</p>
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("storage.migrate.cancel")}
        </button>
        <button
          type="button"
          onClick={() => onConfirm(false)}
          className="rounded-chat-control bg-chat-inset px-4 py-2 text-body text-fg-secondary transition-colors hover:bg-chat-hover"
        >
          {t("storage.migrate.pathOnly")}
        </button>
        <button
          type="button"
          onClick={() => onConfirm(true)}
          disabled={lexicallyNested}
          title={lexicallyNested ? t("storage.migrate.nestedTitle") : undefined}
          className="rounded-chat-control bg-brand px-4 py-2 text-body text-on-accent transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t("storage.migrate.withData")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
