import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CommandError, invokeCmd } from "../../../../platform/invoke";
import { CMD } from "../../../../platform/commands";
import { requireAccountScopeToken } from "../../../../platform/accountScope";
import { ConfirmModal } from "../../../../components/Layout/projectFiles/ConfirmModal";
import { ExpandableTextarea } from "../../../../shared/ui/ExpandableTextarea";
import { SettingsActionButton } from "../../ui/SettingsRows";
import { transientSuccess, type TransientInput } from "../../ui/useTransientMessage";
import { RULE_FILE_MAX_BYTES } from "./ruleFileConstants";

const EDITOR_MIN_ROWS = 14;

export interface OpenRuleFile {
  memberId: string;
  relativePath: string;
  editable: boolean;
  content: string;
  /** 读取时的内容哈希；`null` = 文件还不存在，保存即新建。 */
  contentHash: string | null;
}

/** 规则文件编辑器：保存带读取时的哈希，文件被别处改过则由宿主拒绝并提示冲突。 */
export function RuleFileEditor({
  workspaceUuid,
  file,
  onSaved,
  onClose,
  onError,
}: {
  workspaceUuid: string;
  file: OpenRuleFile;
  onSaved: (file: OpenRuleFile) => void;
  onClose: () => void;
  onError: (message: TransientInput) => void;
}) {
  const { t } = useTranslation("settings");
  const [draft, setDraft] = useState(file.content);
  const [saving, setSaving] = useState(false);
  const bytes = new TextEncoder().encode(draft).length;
  const dirty = draft !== file.content || file.contentHash === null;
  // 关闭前只拦「真改过字」的；新建但没动过的文件关掉不丢东西。
  const edited = draft !== file.content;
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const requestClose = () => (edited ? setConfirmingDiscard(true) : onClose());
  const canSave = file.editable && !saving && dirty && bytes <= RULE_FILE_MAX_BYTES;
  const title = file.editable
    ? t("memoryPrompts.rules.editing", { path: file.relativePath })
    : t("memoryPrompts.rules.viewing", { path: file.relativePath });

  const save = async () => {
    setSaving(true);
    try {
      const saved = await invokeCmd(CMD.PROJECT_RULES_WRITE, {
        workspaceUuid,
        memberId: file.memberId,
        relativePath: file.relativePath,
        content: draft,
        expectedHash: file.contentHash,
        scopeToken: requireAccountScopeToken(),
      });
      onSaved({ ...file, content: saved.content, contentHash: saved.contentHash });
      onError(transientSuccess(t("memoryPrompts.rules.saved", { path: file.relativePath })));
    } catch (e) {
      onError(
        CommandError.is(e) && e.code === "PROJECT_RULES_CONFLICT"
          ? t("memoryPrompts.rules.conflict")
          : String(e),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2 border-t border-chat-divider px-4 py-3" data-testid="rule-editor">
      <div className="text-caption font-medium text-fg-secondary">{title}</div>
      {!file.editable && (
        <p className="text-caption text-warning">{t("memoryPrompts.rules.deprecatedHint")}</p>
      )}
      {file.contentHash === null && (
        <p className="text-caption text-fg-muted">{t("memoryPrompts.rules.newFile")}</p>
      )}
      {/* 自动长高（最高 60vh），右上角可展开到大弹窗；Ctrl+Enter 等于「保存」。 */}
      <ExpandableTextarea
        value={draft}
        readOnly={!file.editable}
        onValueChange={setDraft}
        onSubmit={() => {
          if (canSave) void save();
        }}
        submitAction="save"
        minRows={EDITOR_MIN_ROWS}
        spellCheck={false}
        aria-label={file.relativePath}
        expandTitle={title}
        limit={{ max: RULE_FILE_MAX_BYTES, unit: "bytes" }}
        monospace
        className="max-h-[60vh] w-full rounded-chat-control bg-chat-field px-3 py-2 text-body text-fg outline-none transition-colors focus:bg-chat-field-focus"
      />
      <div className="flex items-center justify-between gap-3">
        <span
          className={`text-caption ${bytes > RULE_FILE_MAX_BYTES ? "text-danger" : "text-fg-subtle"}`}
        >
          {t("memoryPrompts.rules.bytes", { count: bytes, max: RULE_FILE_MAX_BYTES })}
        </span>
        <div className="flex gap-2">
          <SettingsActionButton inline onClick={requestClose}>
            {t("memoryPrompts.rules.close")}
          </SettingsActionButton>
          {file.editable && (
            <SettingsActionButton inline disabled={!canSave} onClick={() => void save()}>
              {t("memoryPrompts.rules.save")}
            </SettingsActionButton>
          )}
        </div>
      </div>
      {confirmingDiscard && (
        <ConfirmModal
          title={t("memoryPrompts.rules.discardConfirm.title")}
          message={t("memoryPrompts.rules.discardConfirm.message", { path: file.relativePath })}
          confirmLabel={t("memoryPrompts.rules.discardConfirm.action")}
          onConfirm={onClose}
          onCancel={() => setConfirmingDiscard(false)}
        />
      )}
    </div>
  );
}
