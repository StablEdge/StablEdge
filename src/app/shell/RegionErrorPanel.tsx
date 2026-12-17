import { tNs } from "../../i18n/t";
import { ActionButton } from "../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../shared/ui/actionButtonConstants";
import {
  REGION_ERROR_I18N_KEY,
  REGION_ERROR_I18N_NS,
  REGION_ERROR_TEST_ID,
} from "./regionErrorConstants";

export interface RegionErrorPanelProps {
  error: Error | null;
  /** 不传就不显示「重试」。 */
  onRetry?: () => void;
  /** 主页面区：回到对话页。 */
  onBackToChat?: () => void;
  /** 登录、引导：整窗重新加载。 */
  onReload?: () => void;
  /** 独立小窗：关掉这个窗口。 */
  onClose?: () => void;
  /** 窄区域（侧栏）：只留「重试」，标题放悬停提示。 */
  compact?: boolean;
}

const text = (key: string) => tNs(REGION_ERROR_I18N_NS, key);

/**
 * 分区出错时的占位面板：只占出错的那一块，用主题色，不铺满整窗。
 * 用 `tNs` 而不是 hook：出错时所在子树可能已经拿不到 i18n 上下文。
 */
export function RegionErrorPanel({
  error,
  onRetry,
  onBackToChat,
  onReload,
  onClose,
  compact = false,
}: RegionErrorPanelProps) {
  if (compact) {
    return (
      <div
        role="alert"
        data-testid={REGION_ERROR_TEST_ID.panel}
        title={text(REGION_ERROR_I18N_KEY.title)}
        className="flex min-h-0 flex-1 flex-col items-center justify-start overflow-hidden px-1 py-4"
      >
        {onRetry ? (
          <ActionButton data-testid={REGION_ERROR_TEST_ID.retry} onClick={onRetry}>
            {text(REGION_ERROR_I18N_KEY.retry)}
          </ActionButton>
        ) : null}
      </div>
    );
  }
  return (
    <div
      role="alert"
      data-testid={REGION_ERROR_TEST_ID.panel}
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 py-4 text-center"
    >
      <p className="text-body font-medium text-fg-secondary">{text(REGION_ERROR_I18N_KEY.title)}</p>
      <p className="max-w-md text-caption text-fg-muted">{text(REGION_ERROR_I18N_KEY.desc)}</p>
      {error?.message ? (
        <p className="max-h-20 max-w-md overflow-auto break-words text-caption text-fg-subtle">
          {error.message}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        {onBackToChat ? (
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.PRIMARY}
            data-testid={REGION_ERROR_TEST_ID.backToChat}
            onClick={onBackToChat}
          >
            {text(REGION_ERROR_I18N_KEY.backToChat)}
          </ActionButton>
        ) : null}
        {onReload ? (
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.PRIMARY}
            data-testid={REGION_ERROR_TEST_ID.reload}
            onClick={onReload}
          >
            {text(REGION_ERROR_I18N_KEY.reload)}
          </ActionButton>
        ) : null}
        {onRetry ? (
          <ActionButton data-testid={REGION_ERROR_TEST_ID.retry} onClick={onRetry}>
            {text(REGION_ERROR_I18N_KEY.retry)}
          </ActionButton>
        ) : null}
        {onClose ? (
          <ActionButton data-testid={REGION_ERROR_TEST_ID.close} onClick={onClose}>
            {text(REGION_ERROR_I18N_KEY.close)}
          </ActionButton>
        ) : null}
      </div>
    </div>
  );
}
