import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { IntakeAllowExecField } from "../../issues/intake/ExecCapControls";
import { todoTitle, type TodoCandidate } from "./todoCandidates";
import type { TodoAcceptOptions } from "./todoAccept";
import { TODO_DIALOG_HINT_CLASS, TODO_DIALOG_TITLE_CLASS, TODO_KEY } from "./todoConstants";

export interface TodoHandoffDialogProps {
  todo: TodoCandidate;
  onConfirm: (options: TodoAcceptOptions) => void;
  onCancel: () => void;
}

/**
 * 外部来源 / 同事派来的待办交给这个对话前确认一下（方案 §3.3）。
 * 外部来源和待接入详情同一口径：只做到本地、做完由你验收，「允许在本机执行命令和联网」默认不勾；
 * 同事派来的只说明「会替你接受，再交给这个对话」，不给执行勾选（宿主那条路径不认它）。
 */
export function TodoHandoffDialog({ todo, onConfirm, onCancel }: TodoHandoffDialogProps) {
  const { t } = useTranslation("chat");
  const [allowExec, setAllowExec] = useState(false);
  const external = todo.kind === "intake";

  return (
    <AppModal variant="compact" onClose={onCancel}>
      <AppModalHeader title={t(TODO_KEY.confirmTitle)} closeLabel={t(TODO_KEY.confirmCancel)} />
      <AppModalBody>
        <div className="space-y-3">
          <p className={TODO_DIALOG_TITLE_CLASS}>{todoTitle(todo)}</p>
          <p className={TODO_DIALOG_HINT_CLASS}>
            {external ? t(TODO_KEY.confirmExternal) : t(TODO_KEY.confirmOffer)}
          </p>
          {external && <IntakeAllowExecField checked={allowExec} onChange={setAllowExec} />}
        </div>
      </AppModalBody>
      <AppModalFooter>
        <ActionButton variant={ACTION_BUTTON_VARIANT.GHOST} onClick={onCancel}>
          {t(TODO_KEY.confirmCancel)}
        </ActionButton>
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.PRIMARY}
          onClick={() => onConfirm({ allowExec: external && allowExec })}
        >
          {t(TODO_KEY.confirmOk)}
        </ActionButton>
      </AppModalFooter>
    </AppModal>
  );
}
