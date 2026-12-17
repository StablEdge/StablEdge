import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { DropdownShell } from "../../../shared/ui/overlay";
import {
  CHIP_CLASS,
  PICKER_ALERT_CLASS,
  CHIP_KEY_CLASS,
  CHIP_POPOVER_OFFSET,
  CHIP_VALUE_CLASS,
  PICKER_EMPTY_CLASS,
  PICKER_GROUP_TITLE_CLASS,
  PICKER_KEYS,
  PICKER_OPTION_ACTIVE_CLASS,
  PICKER_OPTION_CLASS,
  PICKER_OPTION_HINT_CLASS,
  PICKER_OPTION_SELECTED_CLASS,
  PICKER_PANEL_CLASS,
  PICKER_SEARCH_CLASS,
} from "./constants";
import {
  moveIndex,
  orderByGroups,
  shownGroups,
  visibleOptions,
  type PickerGroup,
  type PickerOption,
} from "./pickerOptions";

export interface OptionPopoverProps {
  /** chip 左侧的键名，也是按钮与列表的无障碍名。 */
  label: string;
  /** chip 上显示的当前值。 */
  valueText: string;
  groups: readonly PickerGroup[];
  options: readonly PickerOption[];
  selectedId: string | null;
  onSelect: (optionId: string) => void;
  searchPlaceholder: string;
  /** 搜索没有结果时的提示。 */
  noMatchText: string;
  disabled?: boolean;
  testId?: string;
  /** 搜索词变化（含打开时清空）；需要走后端搜索的调用方用。 */
  onQueryChange?: (query: string) => void;
  /**
   * 列表下方的额外操作（如「收回」）；拿到的 `close` 用来先关面板，`pickActive` 选中当前高亮项
   *（同按 Enter，给「确定」按钮用；没有高亮项时什么都不做）。
   */
  footer?: (close: () => void, pickActive: () => void) => ReactNode;
  /** 挂载即打开面板（看板松手后直接选负责人）；不给时只能点 chip 打开。 */
  defaultOpen?: boolean;
  /** 面板开关变化（含选中后收起、Esc、点外面）；选中时先回调 `onSelect` 再回调 `false`。 */
  onOpenChange?: (open: boolean) => void;
  /**
   * 打开时先高亮这一项（看板派单默认「新开对话」，回车即选它）；不给或不在列表里时与原来一样
   * 高亮当前选中项、没有选中项时第一项。只影响高亮，不改 `selectedId`。
   */
  initialActiveId?: string;
}

/**
 * 分组单选弹出层：chip 触发，面板里搜索 + 分组列表。键盘：↑↓ / Home / End 移动高亮，
 * Enter 选中，Esc 只关面板（拦住冒泡，免得连带关掉外层弹窗）。
 */
export function OptionPopover({
  label,
  valueText,
  groups,
  options,
  selectedId,
  onSelect,
  searchPlaceholder,
  noMatchText,
  disabled = false,
  testId,
  onQueryChange,
  footer,
  defaultOpen = false,
  onOpenChange,
  initialActiveId,
}: OptionPopoverProps) {
  const [open, setOpenState] = useState(defaultOpen);
  const [query, setQuery] = useState("");
  /** 打开时高亮哪一项：`initialActiveId` 优先，其次当前选中项，都没有时第一项。 */
  const openingActive = () => {
    const ids = orderByGroups(visibleOptions(options, ""), groups).map((option) => option.id);
    const preferred = initialActiveId ? ids.indexOf(initialActiveId) : -1;
    if (preferred >= 0) return preferred;
    return selectedId ? ids.indexOf(selectedId) : 0;
  };
  const [active, setActive] = useState(() => (defaultOpen ? openingActive() : -1));
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const ordered = useMemo(
    () => orderByGroups(visibleOptions(options, query), groups),
    [options, query, groups],
  );
  const visibleGroups = useMemo(() => shownGroups(groups, ordered), [groups, ordered]);

  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  };

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) return;
    setQuery("");
    onQueryChange?.("");
    setActive(openingActive());
  };

  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);

  const pick = (option: PickerOption) => {
    onSelect(option.id);
    setOpen(false);
  };

  const pickActive = () => {
    const option = ordered[active];
    if (option) pick(option);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const count = ordered.length;
    const keyMoves: Partial<Record<string, number>> = {
      [PICKER_KEYS.next]: moveIndex(active, 1, count),
      [PICKER_KEYS.prev]: moveIndex(active, -1, count),
      [PICKER_KEYS.first]: count ? 0 : -1,
      [PICKER_KEYS.last]: count - 1,
    };
    const moved = keyMoves[event.key];
    if (moved !== undefined) {
      event.preventDefault();
      setActive(moved);
      return;
    }
    if (event.key === PICKER_KEYS.pick) {
      event.preventDefault();
      pickActive();
      return;
    }
    if (event.key === PICKER_KEYS.close) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };

  const optionDomId = (index: number) => `${listId}-${index}`;

  return (
    <DropdownShell
      open={open}
      onOpenChange={changeOpen}
      role="dialog"
      offset={CHIP_POPOVER_OFFSET}
      className={PICKER_PANEL_CLASS}
      floatingProps={{ onKeyDown, "aria-label": label }}
      trigger={({ ref, getReferenceProps }) => (
        <button
          {...getReferenceProps({
            onKeyDown: (event: KeyboardEvent) => {
              if (open && event.key === PICKER_KEYS.close) onKeyDown(event);
              else if (!open && event.key === PICKER_KEYS.next) {
                event.preventDefault();
                changeOpen(true);
              }
            },
          })}
          ref={ref}
          type="button"
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={`${label} ${valueText}`}
          data-testid={testId}
          className={CHIP_CLASS}
        >
          <span className={CHIP_KEY_CLASS}>{label}</span>
          <span className={CHIP_VALUE_CLASS}>{valueText}</span>
          <span aria-hidden="true" className={CHIP_KEY_CLASS}>
            ▾
          </span>
        </button>
      )}
    >
      <input
        ref={searchRef}
        className={PICKER_SEARCH_CLASS}
        value={query}
        placeholder={searchPlaceholder}
        aria-label={searchPlaceholder}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={active >= 0 ? optionDomId(active) : undefined}
        onChange={(event) => {
          setQuery(event.target.value);
          onQueryChange?.(event.target.value);
          setActive(0);
        }}
      />
      <div id={listId} role="listbox" aria-label={label}>
        {ordered.length === 0 && visibleGroups.every((group) => !group.emptyText) && (
          <p className={PICKER_EMPTY_CLASS}>{noMatchText}</p>
        )}
        {visibleGroups.map((group) => (
          <div key={group.key} role="group" aria-label={group.title}>
            <div className={PICKER_GROUP_TITLE_CLASS}>
              {group.title}
              {group.note && <span className="ml-1.5">{group.note}</span>}
            </div>
            {group.alert && (
              <p role="alert" className={PICKER_ALERT_CLASS}>
                {group.alert}
              </p>
            )}
            {ordered.every((option) => option.group !== group.key) && group.emptyText && (
              <p className={PICKER_EMPTY_CLASS}>{group.emptyText}</p>
            )}
            {ordered.map((option, index) =>
              option.group !== group.key ? null : (
                <div
                  key={option.id}
                  id={optionDomId(index)}
                  role="option"
                  aria-selected={option.id === selectedId}
                  className={`${PICKER_OPTION_CLASS} ${index === active ? PICKER_OPTION_ACTIVE_CLASS : ""} ${option.id === selectedId ? PICKER_OPTION_SELECTED_CLASS : ""}`}
                  onMouseEnter={() => setActive(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pick(option)}
                >
                  <span className="min-w-0 truncate">{option.label}</span>
                  {option.hint && <small className={PICKER_OPTION_HINT_CLASS}>{option.hint}</small>}
                </div>
              ),
            )}
          </div>
        ))}
      </div>
      {footer?.(() => setOpen(false), pickActive)}
    </DropdownShell>
  );
}
