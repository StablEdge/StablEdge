import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  Copy,
  MessageSquarePlus,
  MessagesSquare,
  Quote,
  TextCursorInput,
} from "../../../shared/ui/icons";
import {
  SelectionBarButton as BarButton,
  SelectionBarDivider as Divider,
} from "../../side-ask/SelectionBarParts";
import {
  EDITOR_ANNOTATE_ACTION as ANNOTATE_ACTION,
  EDITOR_ANNOTATE_ACTION_LABEL_KEY as ACTION_LABEL_KEY,
  EDITOR_QUOTE_TO_CHAT_LABEL_KEY,
  EDITOR_SELECTION_TEST_ID as TEST_ID,
  type EditorAnnotateAction as AnnotateAction,
} from "./selectionToolbarTypes";

const ICON_SIZE = 14;

/** 标注三项：都先写备注；「标注并引用」要有可写的对话分屏才出现。 */
const ANNOTATE_BUTTONS: readonly {
  action: AnnotateAction;
  icon: ReactNode;
  testId: string;
  needsChat: boolean;
}[] = [
  {
    action: ANNOTATE_ACTION.ANNOTATE,
    icon: <MessageSquarePlus size={ICON_SIZE} />,
    testId: TEST_ID.ANNOTATE,
    needsChat: false,
  },
  {
    action: ANNOTATE_ACTION.TO_CHAT,
    icon: <TextCursorInput size={ICON_SIZE} />,
    testId: TEST_ID.ANNOTATE_TO_CHAT,
    needsChat: true,
  },
  {
    action: ANNOTATE_ACTION.NEW_CHAT,
    icon: <MessagesSquare size={ICON_SIZE} />,
    testId: TEST_ID.ANNOTATE_NEW_CHAT,
    needsChat: false,
  },
];

export interface EditorSelectionActionsProps {
  copied: boolean;
  /** 有没有可写入的对话分屏：没有时「引用到对话」「标注并引用」都不显示。 */
  canReferToChat: boolean;
  onCopy: () => void;
  onQuote: () => void;
  onAnnotate: (action: AnnotateAction) => void;
}

/**
 * 浮条按钮行（Word / PPT / Excel 共用，用户 11-22 定的顺序）：
 * 复制｜引用到对话 ‖ 标注｜标注并引用到对话｜标注并新建对话。前两项不建标注，后三项先写备注。
 */
export function EditorSelectionActions({
  copied,
  canReferToChat,
  onCopy,
  onQuote,
  onAnnotate,
}: EditorSelectionActionsProps) {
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
          testId={TEST_ID.QUOTE_TO_CHAT}
        />
      )}
      <Divider />
      {ANNOTATE_BUTTONS.filter((button) => canReferToChat || !button.needsChat).map((button) => (
        <BarButton
          key={button.action}
          icon={button.icon}
          label={t(ACTION_LABEL_KEY[button.action])}
          onClick={() => onAnnotate(button.action)}
          testId={button.testId}
        />
      ))}
    </>
  );
}
