import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { MemoryKind } from "../../../../generated/commands";
import { MEMORY_TITLE_MAX_CHARS } from "../../../../generated/memoryProtocol";
import { ExpandableTextarea } from "../../../../shared/ui/ExpandableTextarea";
import { ListEditor } from "../../../../shared/ui/ListEditor";
import { SettingsActionButton, SettingsDropdown, type SettingsOption } from "../../ui/SettingsRows";
import { MEMORY_INPUT_CLASS } from "./MemoryEntryRow";
import {
  budgetFull,
  MEMORY_TEXT_ROWS,
  memoryTextLimit,
  rejectMemory,
  REJECTION_PARAMS,
  type DeepBudget,
} from "./memoryRules";

/** 下拉宽度与筛选行一致。 */
const DROPDOWN_CLASS = "w-36 shrink-0";

export interface MemoryDraft {
  /** `user` 或工作区 uuid。 */
  target: string;
  kind: MemoryKind;
  title: string;
  text: string;
  tags: string[];
}

/**
 * 「新增记忆」表单：点页顶「新增记忆」后展开，「添加」成功或「取消」后由外层收起。
 * 正文自动长高，Ctrl+Enter 等于「添加」；经验记忆可展开到大弹窗编辑。标签逐个确认（Enter 或逗号）。
 */
export function MemoryAddForm({
  defaultTarget,
  targetOptions,
  budgetOf,
  onAdd,
  onCancel,
}: {
  defaultTarget: string;
  targetOptions: Array<SettingsOption<string>>;
  /** 目标范围的深刻记忆用量。 */
  budgetOf: (target: string) => DeepBudget;
  /** 成功返回 true；失败由外层提示，表单内容保留。 */
  onAdd: (draft: MemoryDraft) => Promise<boolean>;
  onCancel: () => void;
}) {
  const { t } = useTranslation("settings");
  const [draft, setDraft] = useState<MemoryDraft>({
    target: defaultTarget,
    kind: "experience",
    title: "",
    text: "",
    tags: [],
  });
  const [busy, setBusy] = useState(false);
  const patch = (change: Partial<MemoryDraft>) => setDraft((d) => ({ ...d, ...change }));

  const budget = budgetOf(draft.target);
  const full = draft.kind === "deep" && budgetFull(budget);
  const rejection = draft.text.trim()
    ? rejectMemory(draft.kind, draft.text, draft.title, budget)
    : null;
  const canAdd = !busy && draft.text.trim().length > 0 && !full && rejection === null;
  const experience = draft.kind === "experience";

  const submit = async () => {
    if (!canAdd) return;
    setBusy(true);
    const ok = await onAdd({ ...draft, text: draft.text.trim() });
    setBusy(false);
    if (ok) setDraft((d) => ({ ...d, title: "", text: "", tags: [] }));
  };

  const kindOptions: Array<SettingsOption<MemoryKind>> = [
    { value: "experience", label: t("memoryPrompts.memory.kindExperience") },
    { value: "deep", label: t("memoryPrompts.memory.kindDeep") },
  ];

  return (
    <div className="space-y-2 border-b border-chat-divider px-4 py-2.5" data-testid="memory-add">
      <div className="flex flex-wrap items-center gap-2">
        <div className={DROPDOWN_CLASS}>
          <SettingsDropdown
            value={draft.kind}
            onChange={(kind) => patch({ kind })}
            ariaLabel={t("memoryPrompts.memory.kind")}
            options={kindOptions}
          />
        </div>
        {experience && (
          <input
            value={draft.title}
            onChange={(e) => patch({ title: e.target.value })}
            aria-label={t("memoryPrompts.memory.entryTitle")}
            placeholder={t("memoryPrompts.memory.titleAuto", { max: MEMORY_TITLE_MAX_CHARS })}
            className={`${MEMORY_INPUT_CLASS} flex-1`}
          />
        )}
      </div>
      <ExpandableTextarea
        autoFocus
        value={draft.text}
        onValueChange={(text) => patch({ text })}
        onSubmit={() => void submit()}
        submitAction="add"
        minRows={MEMORY_TEXT_ROWS.min}
        maxRows={MEMORY_TEXT_ROWS.max}
        expandTitle={experience ? t("memoryPrompts.memory.expandTitle") : undefined}
        limit={memoryTextLimit(draft.kind)}
        showCount
        aria-label={t("memoryPrompts.memory.text")}
        placeholder={t(
          experience
            ? "memoryPrompts.memory.experiencePlaceholder"
            : "memoryPrompts.memory.deepPlaceholder",
        )}
        className={`${MEMORY_INPUT_CLASS} w-full text-body`}
      />
      {(full || rejection) && (
        <p role="alert" className="text-caption text-warning">
          {t(`memoryPrompts.memory.reject.${full ? "deepBudget" : rejection}`, REJECTION_PARAMS)}
        </p>
      )}
      <ListEditor
        variant="chips"
        value={draft.tags}
        onChange={(tags) => patch({ tags })}
        ariaLabel={t("memoryPrompts.memory.tags")}
      />
      <div className="flex flex-wrap items-center gap-2">
        <div className={DROPDOWN_CLASS}>
          <SettingsDropdown
            value={draft.target}
            onChange={(target) => patch({ target })}
            ariaLabel={t("memoryPrompts.memory.addTarget")}
            options={targetOptions}
          />
        </div>
        <span className="flex-1" />
        <SettingsActionButton inline onClick={onCancel}>
          {t("memoryPrompts.memory.cancel")}
        </SettingsActionButton>
        <SettingsActionButton inline disabled={!canAdd} onClick={() => void submit()}>
          {t("memoryPrompts.memory.addSubmit")}
        </SettingsActionButton>
      </div>
    </div>
  );
}
