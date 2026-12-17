import type { TFunction } from "i18next";
import {
  ChevronRight,
  FolderPlus,
  LayoutGrid,
  List,
  Loader2,
  RefreshCw,
  Upload,
  X,
} from "../../shared/ui/icons";
import { HoverTip } from "../../shared/ui/overlay/HoverTip";
import type { CloudTreePathEntry } from "./CloudKnowledgeTree";
import { CLOUD_VIEW, type CloudViewMode } from "./cloudEntryMeta";
import {
  CLOUD_ICON_BUTTON_CLASS,
  CLOUD_PRIMARY_BUTTON_CLASS,
  CLOUD_SECONDARY_BUTTON_CLASS,
} from "./cloudKnowledgeClasses";

/** 面包屑超过这么多级时中间折成「…」：保留第一级和最后两级。 */
const CRUMB_MAX_VISIBLE = 3;
const CRUMB_TAIL = 2;

interface Props {
  t: TFunction<"kb">;
  path: CloudTreePathEntry[];
  onNavigate: (index: number) => void;
  view: CloudViewMode;
  onViewChange: (view: CloudViewMode) => void;
  loading: boolean;
  uploading: boolean;
  uploadProgress: string | null;
  uploadCancellable: boolean;
  onCancelUpload: () => void;
  onRefresh: () => void;
  onCreateFolder: (() => void) | null;
  onUpload: (() => void) | null;
}

function Breadcrumb({ t, path, onNavigate }: Pick<Props, "t" | "path" | "onNavigate">) {
  if (path.length === 0) {
    return (
      <span className="truncate px-1.5 text-body text-fg-subtle">{t("cloud.selectRoot")}</span>
    );
  }
  const collapsed = path.length > CRUMB_MAX_VISIBLE;
  const visible = collapsed
    ? [0, ...path.map((_, index) => index).slice(-CRUMB_TAIL)]
    : path.map((_, index) => index);
  const fullPath = path.map((entry) => entry.name).join(" › ");
  const separator = <ChevronRight size={13} aria-hidden className="shrink-0 text-fg-subtle" />;
  return (
    <nav aria-label={fullPath} className="flex min-w-0 flex-1 items-center gap-0.5 text-body">
      {visible.map((index, position) => {
        const entry = path[index];
        const last = index === path.length - 1;
        return (
          <span key={entry.uuid} className="flex min-w-0 items-center gap-0.5">
            {position > 0 ? separator : null}
            {collapsed && position === 1 ? (
              <>
                <HoverTip label={fullPath}>
                  {({ ref, getReferenceProps, tipHandlers }) => (
                    <span
                      {...getReferenceProps(tipHandlers)}
                      ref={ref}
                      tabIndex={0}
                      aria-label={fullPath}
                      className="shrink-0 cursor-default rounded px-1.5 py-0.5 text-fg-subtle hover:bg-surface-hover"
                    >
                      …
                    </span>
                  )}
                </HoverTip>
                {separator}
              </>
            ) : null}
            {last ? (
              <span aria-current="page" className="truncate px-1.5 py-0.5 font-medium text-fg">
                {entry.name}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onNavigate(index)}
                className="max-w-40 truncate rounded px-1.5 py-0.5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
              >
                {entry.name}
              </button>
            )}
          </span>
        );
      })}
    </nav>
  );
}

function ViewToggle({ t, view, onViewChange }: Pick<Props, "t" | "view" | "onViewChange">) {
  const options = [
    { value: CLOUD_VIEW.LIST, label: t("cloud.view.list"), Icon: List },
    { value: CLOUD_VIEW.GRID, label: t("cloud.view.grid"), Icon: LayoutGrid },
  ];
  return (
    <div
      role="radiogroup"
      aria-label={t("cloud.view.label")}
      className="inline-flex shrink-0 rounded-lg bg-surface-active p-0.5"
    >
      {options.map(({ value, label, Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={view === value}
          aria-label={label}
          title={label}
          onClick={() => onViewChange(value)}
          className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
            view === value ? "bg-surface text-fg shadow-sm" : "text-fg-muted hover:text-fg"
          }`}
        >
          <Icon size={15} aria-hidden />
        </button>
      ))}
    </div>
  );
}

/** 顶栏：面包屑 → 视图切换 → 刷新（只留图标）→ 次按钮「新建文件夹」→ 主按钮「上传」。 */
export function CloudKnowledgeToolbar(props: Props) {
  const { t, loading, uploading, uploadProgress } = props;
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line-hairline bg-surface pl-3 pr-3.5">
      <Breadcrumb t={t} path={props.path} onNavigate={props.onNavigate} />
      {uploadProgress ? (
        <span className="hidden max-w-64 truncate text-caption text-fg-subtle md:block">
          {uploadProgress}
        </span>
      ) : null}
      {props.uploadCancellable ? (
        <button
          type="button"
          onClick={props.onCancelUpload}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-caption text-fg-muted transition-colors hover:bg-surface-hover hover:text-danger"
          title={t("cloud.upload.cancel")}
        >
          <X size={15} aria-hidden />
          <span className="hidden lg:inline">{t("cloud.upload.cancel")}</span>
        </button>
      ) : null}
      <ViewToggle t={t} view={props.view} onViewChange={props.onViewChange} />
      <button
        type="button"
        onClick={props.onRefresh}
        disabled={loading || uploading}
        aria-label={t("cloud.refresh")}
        title={t("cloud.refresh")}
        className={CLOUD_ICON_BUTTON_CLASS}
      >
        <RefreshCw size={15} aria-hidden className={loading ? "animate-spin" : ""} />
      </button>
      {props.onCreateFolder || props.onUpload ? (
        <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-line" />
      ) : null}
      {props.onCreateFolder ? (
        <button
          type="button"
          onClick={props.onCreateFolder}
          disabled={uploading}
          title={t("action.newFolder")}
          className={CLOUD_SECONDARY_BUTTON_CLASS}
        >
          <FolderPlus size={14} aria-hidden />
          <span className="hidden sm:inline">{t("action.newFolder")}</span>
        </button>
      ) : null}
      {props.onUpload ? (
        <button
          type="button"
          onClick={props.onUpload}
          disabled={uploading}
          title={t("action.upload")}
          className={CLOUD_PRIMARY_BUTTON_CLASS}
        >
          {uploading ? (
            <Loader2 size={14} aria-hidden className="animate-spin" />
          ) : (
            <Upload size={14} aria-hidden />
          )}
          <span className="hidden sm:inline">{t("cloud.upload.action")}</span>
        </button>
      ) : null}
    </div>
  );
}
