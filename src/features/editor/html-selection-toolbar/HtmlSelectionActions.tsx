import { useTranslation } from "react-i18next";
import { Check, Copy, MessageSquarePlus, MessagesSquare, Quote } from "../../../shared/ui/icons";
import {
  SelectionBarButton as BarButton,
  SelectionBarDivider as Divider,
} from "../../side-ask/SelectionBarParts";
import { EDITOR_QUOTE_TO_CHAT_LABEL_KEY } from "../selection-toolbar";
import {
  HTML_SELECTION_ICON_SIZE as ICON_SIZE,
  HTML_SELECTION_TEST_ID as TEST_ID,
} from "./constants";

export interface HtmlSelectionActionsProps {
  copied: boolean;
  /** 有没有可写入的对话分屏：没有时不显示「引用到对话」。 */
  canReferToChat: boolean;
  onCopy: () => void;
  onQuote: () => void;
  onComment: (newChat: boolean) => void;
}

/**
 * HTML 预览浮条的按钮行：复制｜引用到对话 ‖ 进行注释｜注释并新建对话。
 * 前两项与 Office 浮条同款；后两项对应 Office 的「标注」「标注并新建对话」，接 HTML 现有的注释流程
 * （注释保存时本来就写进当前对话，所以没有单独的「注释并引用到对话」）。
 */
export function HtmlSelectionActions({
  copied,
  canReferToChat,
  onCopy,
  onQuote,
  onComment,
}: HtmlSelectionActionsProps) {
  const { t } = useTranslation("editor");
  return (
    <>
      <BarButton
        icon={
          copied ? <Check size={ICON_SIZE} className="text-success" /> : <Copy size={ICON_SIZE} />
        }
        label={copied ? t("chat:selection.copied") : t("chat:selection.copy")}
        onClick={onCopy}
        testId={TEST_ID.COPY}
      />
      {canReferToChat && (
        <BarButton
          icon={<Quote size={ICON_SIZE} />}
          label={t(EDITOR_QUOTE_TO_CHAT_LABEL_KEY)}
          onClick={onQuote}
          testId={TEST_ID.QUOTE}
        />
      )}
      <Divider />
      <BarButton
        icon={<MessageSquarePlus size={ICON_SIZE} />}
        label={t("htmlAnnotate.selection.annotate")}
        onClick={() => onComment(false)}
        testId={TEST_ID.COMMENT}
      />
      <BarButton
        icon={<MessagesSquare size={ICON_SIZE} />}
        label={t("htmlAnnotate.selection.annotateNewChat")}
        onClick={() => onComment(true)}
        testId={TEST_ID.COMMENT_NEW_CHAT}
      />
    </>
  );
}
