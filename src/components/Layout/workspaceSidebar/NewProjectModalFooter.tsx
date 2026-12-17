/**
 * 新建项目弹窗页脚（设计稿 §2）：从左到右是「Enter 创建并开始对话」提示 · 取消（ghost）·
 * 创建项目（soft 次按钮）· 创建并开始对话 ↵（brand 主按钮）。本地、SSH、联调三种来源共用。
 *
 * 创建中：被点的按钮转圈并显示「创建中…」，三个按钮一起禁用。
 * 不提供「创建并开始对话」时（输入框项目选择器、联调组成员编辑）只剩取消和「创建项目」，
 * 「创建项目」升为主按钮，也不显示 Enter 提示。
 */
import { useTranslation } from "react-i18next";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { AppModalFooter } from "../../../shared/ui/AppModal";
import { RingSpinner } from "../../../shared/ui/RingSpinner";
import {
  PROJECT_CREATE_MODE,
  type ProjectCreateMode,
} from "../../../features/workspace-create/constants";

/** 快捷键提示里的键名，不随语言变。 */
const ENTER_KEY_LABEL = "Enter";
const RETURN_KEY_GLYPH = "↵";

const HINT_KBD_CLASS = "rounded border border-line px-1 font-mono text-micro text-fg-muted";
/** 主按钮里的键帽：跟着按钮文字色走，压淡一档。 */
const BUTTON_KBD_CLASS = "rounded border border-current px-1 font-mono text-micro opacity-80";

export interface NewProjectModalFooterProps {
  /** 正在提交的按钮；null 表示没在创建。 */
  savingMode: ProjectCreateMode | null;
  offerStartChat: boolean;
  /** 「创建项目」按钮的文案（联调组来源是「创建联调组」）。 */
  createLabel: string;
  onCancel: () => void;
  onSubmit: (mode: ProjectCreateMode) => void;
}

export function NewProjectModalFooter({
  savingMode,
  offerStartChat,
  createLabel,
  onCancel,
  onSubmit,
}: NewProjectModalFooterProps) {
  const { t } = useTranslation("workspace");
  const busy = savingMode !== null;
  const creatingLabel = (
    <>
      <RingSpinner />
      {t("sidebar.creatingProject")}
    </>
  );
  return (
    <AppModalFooter className="items-center">
      {offerStartChat ? (
        <span
          className="mr-auto flex items-center gap-1 text-micro text-fg-subtle"
          data-testid="new-project-enter-hint"
        >
          <kbd className={HINT_KBD_CLASS}>{ENTER_KEY_LABEL}</kbd>
          {t("sidebar.enterHint")}
        </span>
      ) : null}
      <ActionButton variant={ACTION_BUTTON_VARIANT.GHOST} onClick={onCancel} disabled={busy}>
        {t("sidebar.cancel")}
      </ActionButton>
      <ActionButton
        variant={offerStartChat ? ACTION_BUTTON_VARIANT.SOFT : ACTION_BUTTON_VARIANT.PRIMARY}
        onClick={() => onSubmit(PROJECT_CREATE_MODE.CREATE)}
        disabled={busy}
        aria-busy={savingMode === PROJECT_CREATE_MODE.CREATE || undefined}
        data-testid="new-project-create"
      >
        {savingMode === PROJECT_CREATE_MODE.CREATE ? creatingLabel : createLabel}
      </ActionButton>
      {offerStartChat ? (
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.PRIMARY}
          onClick={() => onSubmit(PROJECT_CREATE_MODE.START_CHAT)}
          disabled={busy}
          aria-busy={savingMode === PROJECT_CREATE_MODE.START_CHAT || undefined}
          data-testid="new-project-start-chat"
        >
          {savingMode === PROJECT_CREATE_MODE.START_CHAT ? (
            creatingLabel
          ) : (
            <>
              {t("sidebar.createAndChat")}
              <kbd className={BUTTON_KBD_CLASS} aria-hidden>
                {RETURN_KEY_GLYPH}
              </kbd>
            </>
          )}
        </ActionButton>
      ) : null}
    </AppModalFooter>
  );
}
