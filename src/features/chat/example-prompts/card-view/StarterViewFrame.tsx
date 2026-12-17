/**
 * 查看浮层里宿主画的部分：标题行（插件图标 · 插件名 · 卡片文案 · ×）在所有状态下都一样，
 * 不随加载 / 失败 / 崩溃变化；状态卡盖在页面上方。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { PluginStarterCard } from "../../../../generated/commands";
import { AlertTriangle, Loader2, RefreshCw, X } from "../../../../shared/ui/icons";
import { PluginIcon } from "../../../knowledge-plugins/PluginIcon";
import {
  STARTER_VIEW_CLOSE_CLASS,
  STARTER_VIEW_CLOSE_ICON_PX,
  STARTER_VIEW_HEADER_CLASS,
  STARTER_VIEW_HEADER_ICON_PX,
  STARTER_VIEW_HEADER_LABEL_CLASS,
  STARTER_VIEW_HEADER_NAME_CLASS,
  STARTER_VIEW_HEADER_SEPARATOR_CLASS,
  STARTER_VIEW_HEADER_TITLE_CLASS,
  STARTER_VIEW_I18N,
  STARTER_VIEW_PHASE,
  STARTER_VIEW_RETRY_CLASS,
  STARTER_VIEW_STATE_CLASS,
  STARTER_VIEW_STATE_ICON_PX,
  STARTER_VIEW_TEST_ID,
  STARTER_VIEW_TITLE_SEPARATOR,
  type StarterViewPhase,
} from "./starterViewConstants";

export interface StarterViewHeaderProps {
  card: PluginStarterCard;
  titleId: string;
  onClose: () => void;
}

export function StarterViewHeader({ card, titleId, onClose }: StarterViewHeaderProps) {
  const { t } = useTranslation("chat");
  const closeLabel = t(STARTER_VIEW_I18N.CLOSE);
  return (
    <div className={STARTER_VIEW_HEADER_CLASS}>
      <PluginIcon
        pluginId={card.pluginId}
        hasIcon={card.pluginHasIcon}
        sizePx={STARTER_VIEW_HEADER_ICON_PX}
      />
      <span id={titleId} className={STARTER_VIEW_HEADER_TITLE_CLASS}>
        <span className={STARTER_VIEW_HEADER_NAME_CLASS}>{card.pluginName}</span>
        <span aria-hidden className={STARTER_VIEW_HEADER_SEPARATOR_CLASS}>
          {STARTER_VIEW_TITLE_SEPARATOR}
        </span>
        <span className={STARTER_VIEW_HEADER_LABEL_CLASS} title={card.label}>
          {card.label}
        </span>
      </span>
      <button
        type="button"
        className={STARTER_VIEW_CLOSE_CLASS}
        aria-label={closeLabel}
        title={closeLabel}
        data-testid={STARTER_VIEW_TEST_ID.CLOSE}
        onClick={onClose}
      >
        <X size={STARTER_VIEW_CLOSE_ICON_PX} aria-hidden />
      </button>
    </div>
  );
}

export interface StarterViewStateCardProps {
  phase: StarterViewPhase;
  onRetry: () => void;
}

/** 加载中 / 加载失败（带重试）/ 插件崩溃；页面就绪后不渲染。 */
function StateShell({
  role,
  testId,
  children,
}: {
  role: "status" | "alert";
  testId: string;
  children: ReactNode;
}) {
  return (
    <div className={STARTER_VIEW_STATE_CLASS} role={role} data-testid={testId}>
      {children}
    </div>
  );
}

export function StarterViewStateCard({ phase, onRetry }: StarterViewStateCardProps) {
  const { t } = useTranslation("chat");
  if (phase === STARTER_VIEW_PHASE.READY) return null;
  if (phase === STARTER_VIEW_PHASE.LOADING) {
    return (
      <StateShell role="status" testId={STARTER_VIEW_TEST_ID.LOADING}>
        <Loader2 size={STARTER_VIEW_STATE_ICON_PX} className="animate-spin" aria-hidden />
        <p>{t(STARTER_VIEW_I18N.LOADING)}</p>
      </StateShell>
    );
  }
  if (phase === STARTER_VIEW_PHASE.FAILED) {
    return (
      <StateShell role="alert" testId={STARTER_VIEW_TEST_ID.FAILED}>
        <p>{t(STARTER_VIEW_I18N.LOAD_FAILED)}</p>
        <button
          type="button"
          className={STARTER_VIEW_RETRY_CLASS}
          data-testid={STARTER_VIEW_TEST_ID.RETRY}
          onClick={onRetry}
        >
          <RefreshCw size={STARTER_VIEW_CLOSE_ICON_PX} aria-hidden />
          {t(STARTER_VIEW_I18N.RETRY)}
        </button>
      </StateShell>
    );
  }
  return (
    <StateShell role="alert" testId={STARTER_VIEW_TEST_ID.CRASHED}>
      <AlertTriangle size={STARTER_VIEW_STATE_ICON_PX} className="text-danger" aria-hidden />
      <p>{t(STARTER_VIEW_I18N.CRASHED)}</p>
    </StateShell>
  );
}
