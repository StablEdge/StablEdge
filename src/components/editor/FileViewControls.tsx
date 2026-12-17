import { useTranslation } from "react-i18next";
import {
  Check,
  ChevronDown,
  Code as CodeIcon,
  Columns2,
  Eye,
  Globe,
  PanelRight,
  type LucideIcon,
} from "../../shared/ui/icons";
import {
  FILE_VIEW_MODE,
  useFilePreviewModeStore,
  type FileViewMode,
} from "../../stores/filePreviewModeStore";
import { getModKeyLabel } from "../../i18n/modKey";
import { PREVIEW_SPLIT_SHORTCUT_SUFFIX } from "../../features/editor/preview-split/constants";
import { ToolbarLabel, useToolbarCompact } from "../../shared/ui/toolbar";
import { canPreview, canPreviewInBrowser } from "./constants";
import { HtmlOpenSystemBrowserButton } from "./HtmlOpenSystemBrowserButton";
import { MenuDropdown, MenuItem } from "./FileViewMenu";

const VIEW_MODES: FileViewMode[] = [
  FILE_VIEW_MODE.PREVIEW,
  FILE_VIEW_MODE.CODE,
  FILE_VIEW_MODE.SPLIT,
];

const MODE_ICON: Record<FileViewMode, LucideIcon> = {
  [FILE_VIEW_MODE.PREVIEW]: Eye,
  [FILE_VIEW_MODE.CODE]: CodeIcon,
  [FILE_VIEW_MODE.SPLIT]: Columns2,
};

const MODE_LABEL_KEY: Record<FileViewMode, string> = {
  [FILE_VIEW_MODE.PREVIEW]: "file.preview",
  [FILE_VIEW_MODE.CODE]: "file.code",
  [FILE_VIEW_MODE.SPLIT]: "file.split",
};

const DEFAULT_LABEL_KEY: Record<FileViewMode, string> = {
  [FILE_VIEW_MODE.PREVIEW]: "file.defaultPreview",
  [FILE_VIEW_MODE.CODE]: "file.defaultCode",
  [FILE_VIEW_MODE.SPLIT]: "file.defaultSplit",
};

const MODE_ICON_SIZE = 13;

/** 三段开关右侧「默认视图」小箭头：与三段同高，左侧一道细分隔线表示它属于这组开关。 */
const DEFAULT_CARET_CLASS =
  "ml-0.5 flex items-center self-stretch rounded border-l border-line px-0.5 text-fg-muted transition-colors hover:bg-surface hover:text-fg-secondary";

const TOOL_BUTTON_CLASS =
  "flex items-center gap-1 rounded px-1.5 py-0.5 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-secondary";

/**
 * 可预览文件顶栏的视图控件：「预览 / 源码 / 并排」三段开关（右侧小箭头选新打开文件的默认视图）；HTML 再多
 * 「内置浏览器」下拉（地球）和「在系统浏览器打开」快捷按钮。编辑器标签和临时预览窗共用。
 *
 * 打开入口分工：系统浏览器只走快捷按钮（与 Office「用系统应用打开」同款），地球下拉只放
 * 应用内的浏览器标签，两处不重复。
 *
 * `onPreviewInBrowserToSide` 只有身在编辑分屏组里的调用方才传（它要知道「右边」是谁）；
 * 不传就不显示「在右侧分屏用浏览器预览」。
 *
 * `systemBrowserButton=false`：调用方自己把快捷按钮放到工具条最右（编辑器文件工具条），
 * 这里不再渲染；默认跟在地球下拉后面（临时预览窗里它本来就在最右）。
 */
export function FileViewControls({
  path,
  mode,
  onModeChange,
  onPreviewInBrowserTab,
  onPreviewInBrowserToSide,
  systemBrowserButton = true,
}: {
  path: string;
  mode: FileViewMode;
  onModeChange: (mode: FileViewMode) => void;
  onPreviewInBrowserTab: () => void;
  onPreviewInBrowserToSide?: () => void;
  systemBrowserButton?: boolean;
}) {
  const { t } = useTranslation("editor");
  const defaultMode = useFilePreviewModeStore((s) => s.defaultMode);
  const setDefaultMode = useFilePreviewModeStore((s) => s.setDefaultMode);
  // 工具条收成只显示图标时，三段开关的文字挪进悬停提示。
  const compact = useToolbarCompact();
  if (!canPreview(path)) return null;

  const splitTitle = t("file.splitTitle", {
    shortcut: `${getModKeyLabel()}+${PREVIEW_SPLIT_SHORTCUT_SUFFIX}`,
  });

  const defaultOption = (option: FileViewMode, close: () => void) => (
    <MenuItem
      key={option}
      testId={`file-view-default-${option}`}
      icon={defaultMode === option ? <Check size={14} className="text-brand-500" /> : null}
      label={t(DEFAULT_LABEL_KEY[option])}
      onSelect={() => {
        close();
        setDefaultMode(option);
      }}
    />
  );

  return (
    <>
      <div className="flex items-center rounded-md bg-surface-hover p-0.5">
        <div role="radiogroup" aria-label={t("file.viewMode")} className="flex items-center">
          {VIEW_MODES.map((option) => {
            const active = mode === option;
            const Icon = MODE_ICON[option];
            const label = t(MODE_LABEL_KEY[option]);
            return (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`file-view-mode-${option}`}
                title={option === FILE_VIEW_MODE.SPLIT ? splitTitle : compact ? label : undefined}
                onClick={() => {
                  if (!active) onModeChange(option);
                }}
                className={`flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-body transition-colors ${
                  active ? "bg-surface text-fg shadow-sm" : "text-fg-muted hover:text-fg-secondary"
                }`}
              >
                <Icon size={MODE_ICON_SIZE} />
                <ToolbarLabel>{label}</ToolbarLabel>
              </button>
            );
          })}
        </div>
        {/* 「默认视图」不常驻：收成三段开关右侧的小箭头，悬停提示当前默认值。 */}
        <MenuDropdown
          testId="file-view-default-menu"
          title={t("file.defaultIs", { mode: t(MODE_LABEL_KEY[defaultMode]) })}
          trigger={<ChevronDown size={12} />}
          triggerClassName={DEFAULT_CARET_CLASS}
        >
          {(close) => (
            <>
              <div className="px-3 pb-1 pt-0.5 text-caption text-fg-muted">
                {t("file.defaultView")}
              </div>
              {VIEW_MODES.map((option) => defaultOption(option, close))}
            </>
          )}
        </MenuDropdown>
      </div>
      {canPreviewInBrowser(path) && (
        <MenuDropdown
          testId="file-open-in-browser-menu"
          title={t("browser.openIn")}
          trigger={
            <>
              <Globe size={MODE_ICON_SIZE} />
              <ChevronDown size={12} />
            </>
          }
          triggerClassName={TOOL_BUTTON_CLASS}
        >
          {(close) => (
            <>
              <MenuItem
                testId="file-open-browser-tab"
                icon={<Globe size={14} className="text-fg-muted" />}
                label={t("browser.previewHtml")}
                onSelect={() => {
                  close();
                  onPreviewInBrowserTab();
                }}
              />
              {onPreviewInBrowserToSide && (
                <MenuItem
                  testId="file-open-browser-side"
                  icon={<PanelRight size={14} className="text-fg-muted" />}
                  label={t("browser.previewHtmlToSide")}
                  onSelect={() => {
                    close();
                    onPreviewInBrowserToSide();
                  }}
                />
              )}
            </>
          )}
        </MenuDropdown>
      )}
      {systemBrowserButton && canPreviewInBrowser(path) && (
        <HtmlOpenSystemBrowserButton path={path} />
      )}
    </>
  );
}
