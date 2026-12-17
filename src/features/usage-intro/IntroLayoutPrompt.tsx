import { useTranslation } from "react-i18next";
import { LAYOUT_EDITOR_PRIMARY_BUTTON_CLASS } from "../chat-workspace/layout-editor/constants";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { useLayoutEditStore } from "../chat-workspace/layoutEditStore";
import { useIntroStore } from "./introStore";

/**
 * 首次导览结束后的询问卡。
 *
 * 新安装默认只有对话区，导览里看到的三栏是演示；这里给用户一个当场调布局的入口，
 * 不想调也能之后从顶栏布局下拉里进入。导览只在对话页进行，这里不必再切页。
 */
export function IntroLayoutPrompt() {
  const { t } = useTranslation("usage-intro");
  const pending = useIntroStore((s) => s.layoutPromptPending);
  const dismiss = useIntroStore((s) => s.dismissLayoutPrompt);

  if (!pending) return null;

  const edit = () => {
    dismiss();
    useLayoutEditStore.getState().enter();
  };

  return (
    <AppModal variant="compact" onClose={dismiss}>
      <AppModalHeader title={t("layoutPrompt.title")} closeLabel={t("layoutPrompt.later")} />
      <AppModalBody>
        <p className="whitespace-pre-line text-body text-fg-secondary">{t("layoutPrompt.body")}</p>
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          onClick={dismiss}
          className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("layoutPrompt.later")}
        </button>
        <button type="button" onClick={edit} className={LAYOUT_EDITOR_PRIMARY_BUTTON_CLASS}>
          {t("layoutPrompt.edit")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
