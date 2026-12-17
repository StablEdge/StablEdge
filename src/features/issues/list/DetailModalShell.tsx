/**
 * 统一详情弹窗壳（Q175 D1b，v3 第二节「所有条目点开都是同一种详情弹窗」）：任务与待接入共用
 * 同一尺寸、标题区、关闭按钮与底部快捷键说明；任务另有 ↑ / ↓ 切换上一条 / 下一条，在输入框里
 * 打字时方向键不切换，Esc 关闭由 `ModalRoot` 负责。正文由调用方给（任务详情 / 待接入详情 /
 * 同事派来待接受的任务卡）。任务详情（详情稿 v13）另在标题后面放状态、在切换按钮前面放
 * 「变更历史」，并去掉底部的快捷键说明。
 */
import { useEffect, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { AppModal, AppModalCloseButton, AppModalHeader } from "../../../shared/ui/AppModal";
import {
  ISSUE_DETAIL_MODAL_HEIGHT_CLASS,
  ISSUE_DETAIL_MODAL_WIDTH_CLASS,
  ISSUE_I18N_NS,
  ISSUE_NAV_KEYS,
} from "../constants";

const NAV_BUTTON_CLASS =
  "flex h-8 w-8 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-secondary disabled:pointer-events-none disabled:opacity-40";
const KBD_CLASS = "rounded border border-line px-1 font-mono text-micro text-fg-muted";
const NAV_ICON_SIZE = 16;

export interface DetailModalNav {
  /** -1 上一条，1 下一条。 */
  onStep: (delta: number) => void;
  canPrev: boolean;
  canNext: boolean;
}

export interface DetailModalShellProps {
  title: ReactNode;
  /** 跟在标题后面、同一行的内容（任务详情的状态标签和来源）。 */
  titleAside?: ReactNode;
  description?: ReactNode;
  /** 标题栏右侧、排在上一条 / 下一条前面的按钮。 */
  headerActions?: ReactNode;
  /** 底部的快捷键说明；默认显示。 */
  footerHint?: boolean;
  /** 不给时不画上一条 / 下一条，也不提示 ↑↓（待接入、待接受的派任务）。 */
  nav?: DetailModalNav;
  onClose: () => void;
  /** 标记是哪种条目，便于测试与样式区分。 */
  kind: "issue" | "intake" | "offer" | "declined";
  children: ReactNode;
}

/** 正在输入的控件里方向键归控件自己。 */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

function useNavKeys(nav: DetailModalNav | undefined) {
  const onStep = nav?.onStep;
  const canPrev = nav?.canPrev ?? false;
  const canNext = nav?.canNext ?? false;
  useEffect(() => {
    if (!onStep) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return;
      if (event.key === ISSUE_NAV_KEYS.prev && canPrev) {
        event.preventDefault();
        onStep(-1);
      } else if (event.key === ISSUE_NAV_KEYS.next && canNext) {
        event.preventDefault();
        onStep(1);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [canPrev, canNext, onStep]);
}

export function DetailModalShell({
  title,
  titleAside,
  description,
  headerActions,
  footerHint = true,
  nav,
  onClose,
  kind,
  children,
}: DetailModalShellProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  useNavKeys(nav);
  return (
    <AppModal
      onClose={onClose}
      variant="workspace"
      widthClassName={ISSUE_DETAIL_MODAL_WIDTH_CLASS}
      heightClassName={ISSUE_DETAIL_MODAL_HEIGHT_CLASS}
    >
      <div
        className="flex shrink-0 items-start gap-1 border-b border-line pr-3"
        data-detail-kind={kind}
      >
        <div className="min-w-0 flex-1">
          <AppModalHeader
            title={title}
            titleAside={titleAside}
            description={description}
            showClose={false}
          />
        </div>
        <div className="flex items-center gap-1 pt-4">
          {headerActions}
          {nav && (
            <>
              <button
                type="button"
                className={NAV_BUTTON_CLASS}
                disabled={!nav.canPrev}
                onClick={() => nav.onStep(-1)}
                aria-label={t("issues.detail.prev")}
                title={t("issues.detail.prev")}
              >
                <ChevronUp size={NAV_ICON_SIZE} />
              </button>
              <button
                type="button"
                className={NAV_BUTTON_CLASS}
                disabled={!nav.canNext}
                onClick={() => nav.onStep(1)}
                aria-label={t("issues.detail.next")}
                title={t("issues.detail.next")}
              >
                <ChevronDown size={NAV_ICON_SIZE} />
              </button>
            </>
          )}
          <AppModalCloseButton label={t("issues.detail.close")} />
        </div>
      </div>
      {children}
      {footerHint && (
        <div className="flex shrink-0 items-center justify-center gap-1.5 border-t border-line px-5 py-2 text-caption text-fg-subtle">
          {nav && (
            <>
              <kbd className={KBD_CLASS}>↑</kbd>
              <kbd className={KBD_CLASS}>↓</kbd>
              <span>{t("issues.detail.navHint")}</span>
              <span aria-hidden>·</span>
            </>
          )}
          <kbd className={KBD_CLASS}>Esc</kbd>
          <span>{t("issues.detail.close")}</span>
        </div>
      )}
    </AppModal>
  );
}
