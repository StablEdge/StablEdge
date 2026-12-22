/**
 * 查找条下方的替换行（受控，目前只有 PPT 用）：输入框、「替换」、「全部替换」，替换结果的提示。
 * 与查找条同一族样式，贴在查找条正下方、右对齐，不占布局。
 *
 * 按键：Enter 替换当前命中，Ctrl+Alt+Enter 全部替换，Esc 关闭查找，Alt+C / Alt+W 切开关。
 * 这些键按修饰位 + e.code 认，macOS 上同样生效（⌥C 的 key 是「ç」，所以不能按 key 认）；提示见 officeFindKeyHints。
 */
import { useRef, type CSSProperties, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Replace, ReplaceAll } from "../../shared/ui/icons";
import { FIELD_BARE_INPUT_CLASS } from "../../shared/ui/fieldControlStyles";
import {
  CODE_MATCH_CASE,
  CODE_WHOLE_WORD,
  KEY_ENTER,
  KEY_ESCAPE,
  OFFICE_FIND_BAR_ATTR,
  OFFICE_FIND_BAR_HEIGHT_PX,
  OFFICE_FIND_BAR_WIDTH_PX,
  OFFICE_FIND_EDGE_GAP_PX,
  OFFICE_FIND_ICON_SIZE,
  OFFICE_FIND_ROW_GAP_PX,
  officeFindKeyHints,
} from "./constants";
import { OfficeFindButton } from "./OfficeFindBarParts";

export interface OfficeFindReplaceProps {
  /** 替换行是否展开（查找条上的开关控制）。 */
  expanded: boolean;
  onToggleExpanded: () => void;
  /** 打开替换的快捷键提示（Windows 上是 Ctrl+H，macOS 上是 ⌥⌘F）；没有快捷键为 null。 */
  toggleShortcut?: string | null;
  value: string;
  onValueChange: (value: string) => void;
  onReplace: () => void;
  onReplaceAll: () => void;
  canReplace: boolean;
  canReplaceAll: boolean;
  /** 「替换」不可用的原因（如当前命中在只读备注里），作悬停提示。 */
  replaceDisabledReason?: string | null;
  /** 上一次替换的结果（「已替换 3 处」）；没有为 null。 */
  notice?: string | null;
}

const ROW_CLASS = [
  "sd-find-capsule pointer-events-auto absolute z-30 flex h-[34px] items-center gap-0.5",
  "rounded-full border border-line bg-surface-elevated pl-2.5 pr-1 shadow-md",
].join(" ");

interface OfficeFindReplaceRowProps extends OfficeFindReplaceProps {
  motionClass: string;
  durationMs: number;
  compact: boolean;
  onClose: () => void;
  onToggleMatchCase: () => void;
  onToggleWholeWord: () => void;
}

export function OfficeFindReplaceRow(props: OfficeFindReplaceRowProps) {
  const { t } = useTranslation("editor");
  const inputRef = useRef<HTMLInputElement>(null);
  const tip = (label: string, keys: string) => t("office.find.withShortcut", { label, keys });
  const hints = officeFindKeyHints();
  const replaceLabel = t("office.find.replaceOne");
  const replaceAllLabel = t("office.find.replaceAll");

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === KEY_ESCAPE) {
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
      return;
    }
    if (event.key === KEY_ENTER && event.target === inputRef.current) {
      event.preventDefault();
      event.stopPropagation();
      if (event.ctrlKey && event.altKey) {
        if (props.canReplaceAll) props.onReplaceAll();
      } else if (props.canReplace) props.onReplace();
      return;
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.code === CODE_MATCH_CASE) props.onToggleMatchCase();
      else if (event.code === CODE_WHOLE_WORD) props.onToggleWholeWord();
      else return;
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const style = {
    top: OFFICE_FIND_EDGE_GAP_PX + OFFICE_FIND_BAR_HEIGHT_PX + OFFICE_FIND_ROW_GAP_PX,
    right: OFFICE_FIND_EDGE_GAP_PX,
    width: `min(${OFFICE_FIND_BAR_WIDTH_PX}px, calc(100% - ${OFFICE_FIND_EDGE_GAP_PX * 2}px))`,
    "--sd-find-capsule-ms": `${props.durationMs}ms`,
  } as CSSProperties;

  return (
    <div
      {...{ [OFFICE_FIND_BAR_ATTR]: "" }}
      data-testid="office-find-replace-row"
      onKeyDown={onKeyDown}
      style={style}
      className={`${ROW_CLASS} ${props.motionClass}`}
    >
      <input
        ref={inputRef}
        value={props.value}
        onChange={(event) => props.onValueChange(event.target.value)}
        placeholder={t("office.find.replacePlaceholder")}
        aria-label={t("office.find.replacePlaceholder")}
        className={`${FIELD_BARE_INPUT_CLASS} text-body placeholder:text-fg-subtle`}
      />
      {props.notice ? (
        <span
          data-testid="office-find-replace-notice"
          className={`shrink-0 whitespace-nowrap px-1.5 text-fg-subtle ${
            props.compact ? "text-micro" : "text-caption"
          }`}
        >
          {props.notice}
        </span>
      ) : null}
      <span role="status" aria-live="polite" className="sr-only">
        {props.notice ?? ""}
      </span>
      <OfficeFindButton
        label={replaceLabel}
        title={props.replaceDisabledReason ?? tip(replaceLabel, hints.replace)}
        onClick={props.onReplace}
        disabled={!props.canReplace}
      >
        <Replace size={OFFICE_FIND_ICON_SIZE} />
      </OfficeFindButton>
      <OfficeFindButton
        label={replaceAllLabel}
        title={tip(replaceAllLabel, hints.replaceAll)}
        onClick={props.onReplaceAll}
        disabled={!props.canReplaceAll}
      >
        <ReplaceAll size={OFFICE_FIND_ICON_SIZE} />
      </OfficeFindButton>
    </div>
  );
}
