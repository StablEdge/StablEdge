/** 编辑器工具栏：块样式（章节 / 小节 / … / 正文 / 列表 / 代码）与行内格式。 */
import { Bold, Code, Italic, Link2 } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { BlockStyle, DocBlock } from "./blockTypes";
import { isLockedBlock } from "./blockOps";
import { TOOLBAR_ICON_SIZE } from "./editorUiConstants";

type StyleId = "h3" | "h4" | "h5" | "h6" | "paragraph" | "bullet" | "ordered" | "code";

const STYLE_OPTIONS: ReadonlyArray<{ id: StyleId; labelKey: string; style: BlockStyle }> = [
  { id: "h3", labelKey: "text.editor.style.h3", style: { kind: "heading", level: 3 } },
  { id: "h4", labelKey: "text.editor.style.h4", style: { kind: "heading", level: 4 } },
  { id: "h5", labelKey: "text.editor.style.h5", style: { kind: "heading", level: 5 } },
  { id: "h6", labelKey: "text.editor.style.h6", style: { kind: "heading", level: 6 } },
  { id: "paragraph", labelKey: "text.editor.style.paragraph", style: { kind: "paragraph" } },
  { id: "bullet", labelKey: "text.editor.style.bullet", style: { kind: "list", ordered: false } },
  { id: "ordered", labelKey: "text.editor.style.ordered", style: { kind: "list", ordered: true } },
  { id: "code", labelKey: "text.editor.style.code", style: { kind: "code" } },
];

function styleIdOf(block: DocBlock | null): StyleId | "" {
  if (!block || isLockedBlock(block)) return "";
  if (block.kind === "heading") return `h${block.level}` as StyleId;
  if (block.kind === "list") return block.ordered ? "ordered" : "bullet";
  if (block.kind === "code") return "code";
  return "paragraph";
}

export interface BlockToolbarProps {
  focused: DocBlock | null;
  onStyle: (style: BlockStyle) => void;
  onBold: () => void;
  onItalic: () => void;
  onInlineCode: () => void;
  onLink: () => void;
}

const BUTTON_CLASS =
  "inline-flex h-7 w-7 items-center justify-center rounded text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-40";

export function BlockToolbar({
  focused,
  onStyle,
  onBold,
  onItalic,
  onInlineCode,
  onLink,
}: BlockToolbarProps) {
  const { t } = useTranslation("kb");
  const current = styleIdOf(focused);
  const inlineDisabled = current === "" || current === "code";
  const keep = (event: React.MouseEvent) => event.preventDefault();
  const inlineButtons = [
    { key: "bold", icon: Bold, label: t("text.editor.bold"), run: onBold },
    { key: "italic", icon: Italic, label: t("text.editor.italic"), run: onItalic },
    { key: "code", icon: Code, label: t("text.editor.inlineCode"), run: onInlineCode },
    { key: "link", icon: Link2, label: t("text.editor.link"), run: onLink },
  ];
  return (
    <div
      role="toolbar"
      aria-label={t("text.editor.toolbar")}
      className="sticky top-0 z-10 flex items-center gap-1 border-b border-line bg-surface px-3 py-1.5"
    >
      <select
        value={current}
        disabled={current === ""}
        aria-label={t("text.editor.blockStyle")}
        onChange={(event) => {
          const option = STYLE_OPTIONS.find((o) => o.id === event.target.value);
          if (option) onStyle(option.style);
        }}
        className="h-7 rounded border border-line bg-surface px-2 text-caption text-fg disabled:opacity-40"
      >
        {current === "" ? <option value="">{t("text.editor.noBlock")}</option> : null}
        {STYLE_OPTIONS.map((option) => (
          <option key={option.id} value={option.id}>
            {t(option.labelKey)}
          </option>
        ))}
      </select>
      <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />
      {inlineButtons.map(({ key, icon: Icon, label, run }) => (
        <button
          key={key}
          type="button"
          className={BUTTON_CLASS}
          title={label}
          aria-label={label}
          disabled={inlineDisabled}
          onMouseDown={keep}
          onClick={run}
        >
          <Icon size={TOOLBAR_ICON_SIZE} />
        </button>
      ))}
    </div>
  );
}
