/**
 * 保存冲突（方案 3.3）：别人在你编辑期间改过这篇文档。展示对方版本，让用户在
 * 「覆盖为我的版本 / 另存为新文档 / 放弃我的修改」之间选择；关闭对话框不做任何选择，修改仍保留。
 */
import { useTranslation } from "react-i18next";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { MarkdownPreview } from "../../../components/editor/previews/MarkdownPreview";

interface Props {
  remoteMarkdown: string;
  busy: boolean;
  onOverwrite: () => void;
  onSaveAsNew: () => void;
  onDiscardMine: () => void;
  onClose: () => void;
}

const SECONDARY_BUTTON =
  "rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50";
const PRIMARY_BUTTON =
  "rounded-lg bg-brand px-4 py-2 text-body text-on-accent transition-colors hover:bg-brand-hover disabled:opacity-50";

export function TextKbConflictDialog(props: Props) {
  const { t } = useTranslation("kb");
  return (
    <AppModal variant="workspace" onClose={props.onClose}>
      <AppModalHeader
        title={t("text.conflict.title")}
        description={t("text.conflict.description")}
        closeLabel={t("text.conflict.later")}
      />
      <AppModalBody scrollable={false} className="min-h-0 flex-1">
        <div
          className="h-full overflow-hidden rounded-lg border border-line"
          aria-label={t("text.conflict.theirs")}
        >
          <MarkdownPreview content={props.remoteMarkdown} />
        </div>
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          disabled={props.busy}
          className={SECONDARY_BUTTON}
          onClick={props.onDiscardMine}
        >
          {t("text.conflict.discardMine")}
        </button>
        <button
          type="button"
          disabled={props.busy}
          className={SECONDARY_BUTTON}
          onClick={props.onSaveAsNew}
        >
          {t("text.conflict.saveAsNew")}
        </button>
        <button
          type="button"
          disabled={props.busy}
          className={PRIMARY_BUTTON}
          onClick={props.onOverwrite}
        >
          {t("text.conflict.overwrite")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
