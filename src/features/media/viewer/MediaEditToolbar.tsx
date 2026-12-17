import { useTranslation } from "react-i18next";
import { Check, ImagePlus, Save, Undo } from "../../../shared/ui/icons";
import { MediaToolbar, type MediaToolbarAction } from "./MediaToolbar";
import { MEDIA_TOOLBAR_ICON_SIZE } from "./MediaToolbarButton";
import { MEDIA_I18N_NS } from "./mediaViewerConstants";

export interface MediaEditToolbarProps {
  /** 图片未就绪或导出 / 写入进行中：出口按钮置灰。 */
  actionsDisabled: boolean;
  /** 从输入框里打开的图：多一个主按钮「确定修改」，「插入对话」降为次按钮。 */
  canApply: boolean;
  /** 标注工具组的挂载点（ImageAnnotator 经 portal 渲染进来）。 */
  onToolsSlot: (slot: HTMLElement | null) => void;
  onDiscard: () => void;
  onSaveAs: () => void;
  onAttach: () => void;
  onApply: () => void;
  onClose: () => void;
}

export interface MediaEditTitleProps {
  name: string;
  /** 未保存的改动数；0 时不显示徽标。 */
  changeCount: number;
}

/** 编辑态文件名行（只放文字）：标题 + 「未保存 · N 处改动」。 */
export function MediaEditTitle({ name, changeCount }: MediaEditTitleProps) {
  const { t } = useTranslation(MEDIA_I18N_NS);
  return (
    <>
      <span className="min-w-0 truncate text-body font-medium">
        {t("imageEditor.title", { name })}
      </span>
      {changeCount > 0 && (
        <span className="shrink-0 rounded-full bg-warning-soft px-2 py-0.5 text-caption text-warning">
          {t("imageEditor.unsavedBadge", { count: changeCount })}
        </span>
      )}
    </>
  );
}

/** 编辑态工具栏：标注工具 | 放弃修改、另存为…、插入对话（、确定修改） | 关闭。 */
export function MediaEditToolbar({
  actionsDisabled,
  canApply,
  onToolsSlot,
  onDiscard,
  onSaveAs,
  onAttach,
  onApply,
  onClose,
}: MediaEditToolbarProps) {
  const { t } = useTranslation(MEDIA_I18N_NS);
  const actions: MediaToolbarAction[] = [
    {
      id: "discard",
      text: true,
      label: t("imageEditor.discard"),
      icon: <Undo size={MEDIA_TOOLBAR_ICON_SIZE} />,
      onSelect: onDiscard,
    },
    {
      id: "saveAs",
      text: true,
      label: t("imageEditor.saveAs"),
      icon: <Save size={MEDIA_TOOLBAR_ICON_SIZE} />,
      disabled: actionsDisabled,
      onSelect: onSaveAs,
    },
    {
      id: "attach",
      text: true,
      tone: canApply ? "secondary" : "primary",
      label: t("imageEditor.attach"),
      hint: t("imageEditor.attachHint"),
      icon: <ImagePlus size={MEDIA_TOOLBAR_ICON_SIZE} />,
      disabled: actionsDisabled,
      onSelect: onAttach,
    },
  ];
  if (canApply) {
    actions.push({
      id: "apply",
      text: true,
      tone: "primary",
      label: t("imageEditor.apply"),
      hint: t("imageEditor.applyHint"),
      icon: <Check size={MEDIA_TOOLBAR_ICON_SIZE} />,
      disabled: actionsDisabled,
      onSelect: onApply,
    });
  }
  return (
    <MediaToolbar
      testId="media-edit-toolbar"
      label={t("imageEditor.toolbarLabel")}
      onToolsSlot={onToolsSlot}
      actions={actions}
      closeLabel={t("mediaViewer.close")}
      onClose={onClose}
    />
  );
}
