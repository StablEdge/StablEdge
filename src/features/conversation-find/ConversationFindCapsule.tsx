/**
 * 对话内查找的胶囊输入框：叠在对话标签栏上，从右侧空白处划出，不新开一行。
 * 依次是：输入区、「N/M」计数、上一个、下一个、关闭。
 *
 * 挂载点是标签栏容器（需 `relative`）；本组件整块绝对定位，打开关闭不改变任何布局高度。
 */
import { useEffect, useRef, type CSSProperties, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, Search, X } from "../../shared/ui/icons";
import { FIELD_BARE_INPUT_CLASS, ICON_BUTTON_CLASS } from "../../shared/ui/fieldControlStyles";
import { useConversationFindStore } from "./conversationFindStore";
import {
  FIND_CAPSULE_ENTER_CLASS,
  FIND_CAPSULE_ENTER_MS,
  FIND_CAPSULE_EXIT_MS,
  FIND_ICON_SIZE,
  FIND_KEY_HINT_CLOSE,
  FIND_KEY_HINT_NEXT,
  FIND_KEY_HINT_PREV,
} from "./constants";
import { useConversationFindMatches } from "./useConversationFindMatches";
import { useFindCapsuleLayout } from "./useFindCapsuleLayout";
import { useFindCapsuleMotion } from "./useFindCapsuleMotion";
import "./conversationFind.css";

const CAPSULE_DURATION_VAR = "--sd-find-capsule-ms";
const EMPTY_QUERY = "";

const CAPSULE_CLASS =
  "sd-find-capsule pointer-events-auto absolute inset-y-1.5 z-20 flex items-center rounded-full border bg-surface-elevated shadow-md";

function CapsuleButton({
  label,
  hint,
  onClick,
  disabled,
  children,
}: {
  label: string;
  hint: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  const { t } = useTranslation("workspace");
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`${ICON_BUTTON_CLASS} shrink-0 rounded-full`}
      title={t("find.withShortcut", { label, keys: hint })}
      aria-label={label}
    >
      {children}
    </button>
  );
}

export function ConversationFindCapsule({ threadId }: { threadId: string | null }) {
  const { t } = useTranslation("workspace");
  const anchorRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const id = threadId ?? "";
  const open = useConversationFindStore((s) => Boolean(threadId && s.byThread[id]?.open));
  const query = useConversationFindStore((s) => s.byThread[id]?.query ?? EMPTY_QUERY);
  const focusNonce = useConversationFindStore((s) => s.byThread[id]?.focusNonce ?? 0);
  const setQuery = useConversationFindStore((s) => s.setQuery);
  const close = useConversationFindStore((s) => s.close);
  const { matches, activeIndex, next, prev, status } = useConversationFindMatches(
    threadId,
    open,
    query,
  );
  const motion = useFindCapsuleMotion(open);
  const layout = useFindCapsuleLayout(anchorRef, motion.rendered);

  // 打开时聚焦；已打开再按 Ctrl/Cmd+F（focusNonce 自增）则全选输入。
  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusNonce, open]);

  if (!motion.rendered || !threadId) return null;

  const hasQuery = query.trim().length > 0;
  const feedback = status === "error" ? t("search.error") : status ? t("search.loading") : "";
  const empty = hasQuery && !feedback && matches.length === 0;
  const total = matches.length;
  const current = activeIndex + 1;
  const countText =
    feedback && !total
      ? feedback
      : empty
        ? t("find.noMatches")
        : hasQuery
          ? t("find.matchCount", { current, total })
          : "";
  const liveText =
    feedback && !total
      ? feedback
      : empty
        ? t("find.noMatchesLive")
        : hasQuery
          ? t("find.matchCountLive", { current, total })
          : "";
  const doClose = () => close(threadId);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      doClose();
      return;
    }
    if (event.key === "Enter" && event.target === inputRef.current) {
      event.preventDefault();
      if (event.shiftKey) prev();
      else next();
    }
  };
  const duration =
    motion.motionClass === FIND_CAPSULE_ENTER_CLASS ? FIND_CAPSULE_ENTER_MS : FIND_CAPSULE_EXIT_MS;
  const style = {
    ...layout.style,
    [CAPSULE_DURATION_VAR]: `${duration}ms`,
  } as CSSProperties;

  return (
    <div ref={anchorRef} className="pointer-events-none absolute inset-0">
      <div
        role="search"
        data-testid="conversation-find-capsule"
        data-compact={layout.compact ? "true" : "false"}
        onKeyDown={onKeyDown}
        style={style}
        className={`${CAPSULE_CLASS} ${empty ? "border-danger-border" : "border-line"} ${
          layout.compact ? "gap-0 px-1" : "gap-1 px-2"
        } ${motion.motionClass}`}
      >
        {!layout.compact && (
          <Search size={FIND_ICON_SIZE} aria-hidden="true" className="shrink-0 text-fg-muted" />
        )}
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => setQuery(threadId, event.target.value)}
          placeholder={t("find.placeholder")}
          aria-label={t("find.inputLabel")}
          aria-invalid={empty || undefined}
          className={`${FIELD_BARE_INPUT_CLASS} placeholder:text-fg-subtle`}
        />
        <span
          data-testid="conversation-find-count"
          className={`shrink-0 tabular-nums ${layout.compact ? "text-micro" : "px-1 text-caption"} ${
            empty ? "text-danger" : "text-fg-subtle"
          }`}
        >
          {countText}
        </span>
        <span role="status" aria-live="polite" className="sr-only">
          {liveText}
        </span>
        <CapsuleButton
          label={t("find.prev")}
          hint={FIND_KEY_HINT_PREV}
          onClick={prev}
          disabled={total === 0}
        >
          <ChevronUp size={FIND_ICON_SIZE} />
        </CapsuleButton>
        <CapsuleButton
          label={t("find.next")}
          hint={FIND_KEY_HINT_NEXT}
          onClick={next}
          disabled={total === 0}
        >
          <ChevronDown size={FIND_ICON_SIZE} />
        </CapsuleButton>
        <CapsuleButton label={t("find.close")} hint={FIND_KEY_HINT_CLOSE} onClick={doClose}>
          <X size={FIND_ICON_SIZE} />
        </CapsuleButton>
      </div>
    </div>
  );
}
