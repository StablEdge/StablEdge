/**
 * 「未开始」列底部的快速新建（设计稿）：只填标题，回车创建；负责人默认我自己、来源记为手动新建。
 * 要派给 Agent、写验收标准的，用页头的「新建任务」走完整对话框。
 */
import { Plus } from "../../../shared/ui/icons";
import { useState, type FormEvent, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
} from "../../chat/surface/chatSurfaceStyles";
import { ISSUE_I18N_NS } from "../constants";
import { issueErrorDetail, issueErrorKey } from "../issueLogic";
import { useIssuesStore } from "../issuesStore";
import { quickAddInput } from "./boardLogic";
import { BOARD_I18N_PREFIX, QUICK_ADD_MAX_CHARS } from "./constants";

const P = BOARD_I18N_PREFIX;
const ICON_SIZE = 14;
const CANCEL_KEY = "Escape";

const ADD_ROW_CLASS =
  "flex h-7 w-full shrink-0 items-center gap-1.5 rounded-chat-control px-2 text-left text-caption text-fg-muted transition-colors hover:bg-chat-hover hover:text-fg-secondary";
const FORM_CLASS =
  "flex shrink-0 flex-col gap-2 rounded-chat-block bg-chat-inset p-2.5 shadow-chat-pop";

export function QuickAdd({ onCreated }: { onCreated?: (id: string) => void }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);

  const close = () => {
    setOpen(false);
    setTitle("");
    setFailure(null);
  };
  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const value = title.trim();
    if (!value || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const record = await useIssuesStore.getState().create(quickAddInput(value));
      setTitle("");
      onCreated?.(record.id);
    } catch (error) {
      setFailure(error);
    } finally {
      setBusy(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== CANCEL_KEY) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };

  if (!open) {
    return (
      <button type="button" className={ADD_ROW_CLASS} onClick={() => setOpen(true)}>
        <Plus size={ICON_SIZE} aria-hidden />
        {t(`${P}.add.open`)}
      </button>
    );
  }
  return (
    <form
      className={FORM_CLASS}
      onSubmit={(event) => void submit(event)}
      data-testid="board-quick-add"
    >
      <input
        // 展开就是为了马上输入。
        autoFocus
        value={title}
        maxLength={QUICK_ADD_MAX_CHARS}
        disabled={busy}
        aria-label={t(`${P}.add.placeholder`)}
        placeholder={t(`${P}.add.placeholder`)}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={onKeyDown}
        className="min-w-0 bg-transparent p-0.5 text-body text-fg outline-none placeholder:text-fg-subtle"
      />
      {failure !== null && (
        <div role="alert" className="text-caption text-danger" title={issueErrorDetail(failure)}>
          {t(issueErrorKey(failure), { detail: issueErrorDetail(failure) })}
        </div>
      )}
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-caption text-fg-subtle">
          {t(`${P}.add.hint`)}
        </span>
        <button type="button" className={CHAT_BUTTON_GHOST_CLASS} onClick={close}>
          {t(`${P}.add.cancel`)}
        </button>
        <button
          type="submit"
          disabled={busy || !title.trim()}
          className={CHAT_BUTTON_PRIMARY_CLASS}
        >
          {t(`${P}.add.submit`)}
        </button>
      </div>
    </form>
  );
}
