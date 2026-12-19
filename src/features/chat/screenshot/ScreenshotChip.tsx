/**
 * 输入框工具条上「思考」右边的截图按钮：分体胶囊，左半开始截图，右半小箭头打开设置弹层。
 * 快捷键没设上（被占用 / 注册失败）时箭头上挂红点。
 */
import { useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ICON_SLOT, Scissors, SlotIcon } from "../../../shared/ui/icons";
import { OverlayShell } from "../../../shared/ui/overlay/OverlayShell";
import { CommandError } from "../../../platform/invoke";
import { screenshotStart } from "../../../platform/screenshot";
import { CHAT_DROPDOWN_PANEL } from "../../../components/Chat/dropdownStyles";
import { COMPOSER_CHIP_CLASS, COMPOSER_CHIP_OFF_CLASS } from "../composer/composerClasses";
import { SCREENSHOT_I18N } from "./constants";
import { formatHotkey } from "./hotkeyFormat";
import { notifyScreenshotFailed } from "./screenshotNotices";
import { ScreenshotSettingsPopover } from "./ScreenshotSettingsPopover";
import {
  ensureScreenshotRuntime,
  isHotkeyAvailable,
  isHotkeyProblem,
  registerSettingsAnchor,
  useScreenshotStore,
} from "./screenshotStore";

const ICON_SIZE = 12;
const CHEVRON_SIZE = 10;
const POPOVER_OFFSET = 6;

function isShown(el: HTMLElement | null): boolean {
  return Boolean(el?.isConnected && el.getClientRects().length > 0);
}

export function ScreenshotChip({ compact }: { compact: boolean }) {
  const { t } = useTranslation("chat");
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const settings = useScreenshotStore((s) => s.settings);
  const busy = useScreenshotStore((s) => s.busy);
  const open = useScreenshotStore((s) => s.popoverOwner === id);
  const setPopoverOwner = useScreenshotStore((s) => s.setPopoverOwner);

  useEffect(() => {
    ensureScreenshotRuntime();
    return registerSettingsAnchor(id, () => isShown(rootRef.current));
  }, [id]);
  useEffect(
    () => () => {
      if (useScreenshotStore.getState().popoverOwner === id) setPopoverOwner(null);
    },
    [id, setPopoverOwner],
  );

  const hotkey = formatHotkey(settings?.hotkey ?? "");
  const problem = isHotkeyProblem(settings?.hotkey_state);
  const label = t(SCREENSHOT_I18N.LABEL);
  const title = problem
    ? t(SCREENSHOT_I18N.TITLE_CONFLICT, { hotkey })
    : hotkey && isHotkeyAvailable(settings?.hotkey_state)
      ? t(SCREENSHOT_I18N.TITLE_WITH_HOTKEY, { hotkey })
      : t(SCREENSHOT_I18N.TITLE);

  const start = async () => {
    const store = useScreenshotStore.getState();
    if (store.busy) return;
    store.setBusy(true);
    try {
      await screenshotStart();
    } catch (error: unknown) {
      store.setBusy(false);
      notifyScreenshotFailed(CommandError.is(error) ? error.code : null);
    }
  };

  return (
    <div ref={rootRef} data-testid="composer-screenshot" className="flex shrink-0 items-center">
      <button
        type="button"
        onClick={() => void start()}
        disabled={busy}
        className={`${COMPOSER_CHIP_CLASS} ${COMPOSER_CHIP_OFF_CLASS} rounded-r-none ${
          compact ? "w-6" : "pl-2 pr-1.5"
        }`}
        title={title}
        aria-label={label}
      >
        <Scissors size={ICON_SIZE} />
        {!compact && <span>{label}</span>}
      </button>
      <OverlayShell
        within="panel"
        open={open}
        onOpenChange={(next) => setPopoverOwner(next ? id : null)}
        placement="top-start"
        role="dialog"
        offset={POPOVER_OFFSET}
        className={CHAT_DROPDOWN_PANEL}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            data-testid="composer-screenshot-settings"
            className={`${COMPOSER_CHIP_CLASS} ${COMPOSER_CHIP_OFF_CLASS} relative w-4 rounded-l-none`}
            title={problem ? title : t(SCREENSHOT_I18N.SETTINGS)}
            aria-label={t(SCREENSHOT_I18N.SETTINGS)}
            aria-haspopup="dialog"
            aria-expanded={open}
          >
            <SlotIcon slot={ICON_SLOT.COMPOSER_SELECTOR_CHEVRON} size={CHEVRON_SIZE} />
            {problem && (
              <span
                data-testid="composer-screenshot-alert"
                aria-hidden="true"
                className="absolute right-0 top-0.5 h-1.5 w-1.5 rounded-full bg-badge-danger"
              />
            )}
          </button>
        )}
      >
        <ScreenshotSettingsPopover />
      </OverlayShell>
    </div>
  );
}
