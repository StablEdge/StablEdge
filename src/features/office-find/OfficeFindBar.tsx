/**
 * Office 编辑器共用的查找条（受控组件）：PPT、Word、Excel 各自管数据，组件只管显示和按键。
 *
 * 依次是：放大镜、输入框、「第 N 个 · 共 M 个」、位置标签、开关（区分大小写 / 全字匹配 /
 * 调用方插槽 / 替换）、上一个、下一个、关闭；替换开关展开查找条下方的替换行。同对话查找胶囊一族。
 *
 * 浮在父容器（需 `relative`）右上角，不占布局。查找条内部处理 Enter / Shift+Enter / Esc /
 * Alt+C / Alt+W；Ctrl+F、F3 在编辑器根节点上，由调用方用 `useOfficeFindHotkeys` 处理。
 */
import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  CaseSensitive,
  ChevronDown,
  ChevronUp,
  Loader2,
  Replace,
  Search,
  WholeWord,
  X,
} from "../../shared/ui/icons";
import { FIELD_BARE_INPUT_CLASS } from "../../shared/ui/fieldControlStyles";
import {
  FIND_CAPSULE_ENTER_CLASS,
  FIND_CAPSULE_ENTER_MS,
  FIND_CAPSULE_EXIT_MS,
} from "../conversation-find/constants";
import { useFindCapsuleMotion } from "../conversation-find/useFindCapsuleMotion";
import {
  CODE_MATCH_CASE,
  CODE_WHOLE_WORD,
  KEY_ENTER,
  KEY_ESCAPE,
  OFFICE_FIND_BAR_ATTR,
  OFFICE_FIND_BAR_WIDTH_PX,
  OFFICE_FIND_EDGE_GAP_PX,
  OFFICE_FIND_ICON_SIZE,
  OFFICE_FIND_KEY_HINT_CLOSE,
  OFFICE_FIND_KEY_HINT_MATCH_CASE,
  OFFICE_FIND_KEY_HINT_NEXT,
  OFFICE_FIND_KEY_HINT_PREV,
  OFFICE_FIND_KEY_HINT_WHOLE_WORD,
  OFFICE_FIND_TOGGLE_ICON_SIZE,
} from "./constants";
import { OfficeFindButton, OfficeFindDivider, OfficeFindToggle } from "./OfficeFindBarParts";
import { OfficeFindReplaceRow, type OfficeFindReplaceProps } from "./OfficeFindReplaceRow";
import { useOfficeFindCompact } from "./useOfficeFindCompact";
import { useOfficeFindCounterText, type OfficeFindCounter } from "./useOfficeFindCounterText";
import "../conversation-find/conversationFind.css";

export type { OfficeFindCounter } from "./useOfficeFindCounterText";

export interface OfficeFindBarProps {
  open: boolean;
  query: string;
  onQueryChange: (query: string) => void;
  matchCase: boolean;
  wholeWord: boolean;
  onToggleMatchCase: () => void;
  onToggleWholeWord: () => void;
  /** 全字匹配开关的文字（Excel 传「单元格匹配」）；不传用默认文案。 */
  wholeWordLabel?: string;
  counter: OfficeFindCounter;
  /** 当前命中的位置（「备注」「页眉」「汇总!B3」）；没有就不显示。 */
  locationLabel?: string | null;
  /** 正在数（防抖或 worker 查询中）：计数位置显示转圈。 */
  busy?: boolean;
  /** 调用方自己的开关，排在全字匹配后面。 */
  extraToggles?: ReactNode;
  /** 不传时按父容器宽度自己判断。 */
  compact?: boolean;
  /** 变化时聚焦并全选输入框（已打开时再按 Ctrl+F）。 */
  focusRequest?: number;
  onNext: () => void;
  onPrev: () => void;
  /** 关闭；焦点由调用方交还给编辑器。 */
  onClose: () => void;
  /** 替换（目前只有 PPT）；不传就没有替换开关。 */
  replace?: OfficeFindReplaceProps;
}

const BAR_CLASS = [
  "sd-find-capsule pointer-events-auto absolute z-30 flex h-[34px] items-center",
  "rounded-full border bg-surface-elevated shadow-md",
].join(" ");
const LOCATION_CLASS =
  "mr-0.5 shrink-0 whitespace-nowrap rounded bg-brand-soft px-1.5 text-micro text-brand";
const DURATION_VAR = "--sd-find-capsule-ms";

export function OfficeFindBar(props: OfficeFindBarProps) {
  const { t } = useTranslation("editor");
  const barRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const motion = useFindCapsuleMotion(props.open);
  const autoCompact = useOfficeFindCompact(barRef, motion.rendered);
  const compact = props.compact ?? autoCompact;
  const counter = useOfficeFindCounterText(props.counter, compact);
  const { open, focusRequest } = props;

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [open, focusRequest]);

  if (!motion.rendered) return null;

  const empty = props.counter === "none";
  const navigable =
    typeof props.counter === "object" && props.counter !== null && props.counter.total > 0;
  const wholeWordLabel = props.wholeWordLabel ?? t("office.find.wholeWord");
  const tip = (label: string, keys: string) => t("office.find.withShortcut", { label, keys });
  const matchCaseLabel = t("office.find.matchCase");
  const prevLabel = t("office.find.prev");
  const nextLabel = t("office.find.next");
  const closeLabel = t("office.find.close");
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // 输入法候选窗里的 Enter / Esc 属于输入法。
    if (event.nativeEvent.isComposing) return;
    if (event.key === KEY_ESCAPE) {
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
      return;
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.code === CODE_MATCH_CASE) props.onToggleMatchCase();
      else if (event.code === CODE_WHOLE_WORD) props.onToggleWholeWord();
      else return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === KEY_ENTER && event.target === inputRef.current) {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) props.onPrev();
      else props.onNext();
    }
  };
  const duration =
    motion.motionClass === FIND_CAPSULE_ENTER_CLASS ? FIND_CAPSULE_ENTER_MS : FIND_CAPSULE_EXIT_MS;
  const style = {
    top: OFFICE_FIND_EDGE_GAP_PX,
    right: OFFICE_FIND_EDGE_GAP_PX,
    width: `min(${OFFICE_FIND_BAR_WIDTH_PX}px, calc(100% - ${OFFICE_FIND_EDGE_GAP_PX * 2}px))`,
    [DURATION_VAR]: `${duration}ms`,
  } as CSSProperties;

  const replace = props.replace;
  const replaceLabel = t("office.find.replaceToggle");

  return (
    <>
      <div
        ref={barRef}
        role="search"
        {...{ [OFFICE_FIND_BAR_ATTR]: "" }}
        data-testid="office-find-bar"
        data-compact={compact ? "true" : "false"}
        onKeyDown={onKeyDown}
        style={style}
        className={`${BAR_CLASS} ${empty ? "border-danger-border" : "border-line"} ${
          compact ? "gap-0 px-1" : "gap-0.5 pl-2.5 pr-1"
        } ${motion.motionClass}`}
      >
        {!compact && (
          <Search
            size={OFFICE_FIND_ICON_SIZE}
            aria-hidden="true"
            className="shrink-0 text-fg-muted"
          />
        )}
        <input
          ref={inputRef}
          value={props.query}
          onChange={(event) => props.onQueryChange(event.target.value)}
          placeholder={t("office.find.placeholder")}
          aria-label={t("office.find.inputLabel")}
          aria-invalid={empty || undefined}
          className={`${FIELD_BARE_INPUT_CLASS} text-body placeholder:text-fg-subtle`}
        />
        <span
          data-testid="office-find-count"
          className={`flex shrink-0 items-center whitespace-nowrap tabular-nums ${
            compact ? "px-1 text-micro" : "px-1.5 text-caption"
          } ${empty ? "text-danger" : "text-fg-subtle"}`}
        >
          {props.busy ? (
            <span role="img" aria-label={t("office.find.busy")} className="flex">
              <Loader2
                size={OFFICE_FIND_ICON_SIZE - 2}
                aria-hidden="true"
                className="animate-spin"
              />
            </span>
          ) : (
            counter.text
          )}
        </span>
        {props.locationLabel && !props.busy && (
          <span data-testid="office-find-location" className={LOCATION_CLASS}>
            {props.locationLabel}
          </span>
        )}
        <span role="status" aria-live="polite" className="sr-only">
          {props.busy ? "" : counter.live}
        </span>
        {!compact && <OfficeFindDivider />}
        <OfficeFindToggle
          active={props.matchCase}
          label={matchCaseLabel}
          title={tip(matchCaseLabel, OFFICE_FIND_KEY_HINT_MATCH_CASE)}
          onClick={props.onToggleMatchCase}
        >
          <CaseSensitive size={OFFICE_FIND_TOGGLE_ICON_SIZE} />
        </OfficeFindToggle>
        <OfficeFindToggle
          active={props.wholeWord}
          label={wholeWordLabel}
          title={tip(wholeWordLabel, OFFICE_FIND_KEY_HINT_WHOLE_WORD)}
          onClick={props.onToggleWholeWord}
        >
          <WholeWord size={OFFICE_FIND_TOGGLE_ICON_SIZE} />
        </OfficeFindToggle>
        {props.extraToggles}
        {replace && (
          <OfficeFindToggle
            active={replace.expanded}
            label={replaceLabel}
            title={replace.toggleShortcut ? tip(replaceLabel, replace.toggleShortcut) : undefined}
            onClick={replace.onToggleExpanded}
          >
            <Replace size={OFFICE_FIND_TOGGLE_ICON_SIZE} />
          </OfficeFindToggle>
        )}
        {!compact && <OfficeFindDivider />}
        <OfficeFindButton
          label={prevLabel}
          title={tip(prevLabel, OFFICE_FIND_KEY_HINT_PREV)}
          onClick={props.onPrev}
          disabled={!navigable}
        >
          <ChevronUp size={OFFICE_FIND_ICON_SIZE} />
        </OfficeFindButton>
        <OfficeFindButton
          label={nextLabel}
          title={tip(nextLabel, OFFICE_FIND_KEY_HINT_NEXT)}
          onClick={props.onNext}
          disabled={!navigable}
        >
          <ChevronDown size={OFFICE_FIND_ICON_SIZE} />
        </OfficeFindButton>
        <OfficeFindButton
          label={closeLabel}
          title={tip(closeLabel, OFFICE_FIND_KEY_HINT_CLOSE)}
          onClick={props.onClose}
        >
          <X size={OFFICE_FIND_ICON_SIZE} />
        </OfficeFindButton>
      </div>
      {replace?.expanded && (
        <OfficeFindReplaceRow
          {...replace}
          motionClass={motion.motionClass}
          durationMs={duration}
          compact={compact}
          onClose={props.onClose}
          onToggleMatchCase={props.onToggleMatchCase}
          onToggleWholeWord={props.onToggleWholeWord}
        />
      )}
    </>
  );
}
