/**
 * 新建项目弹窗的表单字段：提交时校验的红框 + 字段下一行红字 caption（设计稿 §2「校验和状态」）。
 * 本地文件夹、项目名称两栏在这里；远程连接、联调成员复用 `FieldError` 显示各自的错误。
 */
import type { ReactNode, Ref } from "react";
import { AlertCircle } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";

/** 出错字段的描边；与 `FIELD_TEXT_INPUT_CLASS` 等字段 class 拼在一起用。 */
export const FIELD_INVALID_CLASS = "border-danger focus:border-danger";

const FIELD_ERROR_ICON_SIZE = 13;

const PATH_BOX_CLASS =
  "min-w-0 flex-1 break-all rounded-md border bg-surface-elevated px-2.5 py-2 text-caption text-fg-muted";

/** 字段下方的一行红字；`action` 跟在文案后面（如「打开该项目」）。 */
export function FieldError({
  id,
  message,
  action,
}: {
  id: string;
  message: string;
  action?: ReactNode;
}) {
  return (
    <div id={id} role="alert" className="flex items-center gap-1.5 text-caption text-danger">
      <AlertCircle size={FIELD_ERROR_ICON_SIZE} className="shrink-0" aria-hidden />
      <span className="min-w-0 break-all">{message}</span>
      {action}
    </div>
  );
}

export interface LocalFolderFieldProps {
  path: string | null;
  error: string | null;
  errorId: string;
  /** 报错后跟的链接（目录已是项目时的「打开该项目」）。 */
  errorAction?: ReactNode;
  disabled: boolean;
  pickRef: Ref<HTMLButtonElement>;
  onPick: () => void;
}

/** 本地项目位置：只读路径框 + 「选择文件夹」按钮。 */
export function LocalFolderField({
  path,
  error,
  errorId,
  errorAction,
  disabled,
  pickRef,
  onPick,
}: LocalFolderFieldProps) {
  const { t } = useTranslation("workspace");
  return (
    <div className="space-y-1">
      <span className="text-caption text-fg-subtle">{t("sidebar.projectLocation")}</span>
      <div className="flex items-center gap-2">
        <div
          className={`${PATH_BOX_CLASS} ${error ? "border-danger" : "border-line"}`}
          title={path ?? undefined}
        >
          {path ?? t("sidebar.noFolderSelected")}
        </div>
        <button
          ref={pickRef}
          type="button"
          onClick={onPick}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className="shrink-0 rounded-md px-3 py-2 text-caption text-info transition-colors hover:bg-info-soft disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t("sidebar.pickFolder")}
        </button>
      </div>
      {error ? <FieldError id={errorId} message={error} action={errorAction} /> : null}
    </div>
  );
}

export interface NameFieldProps {
  label: string;
  placeholder: string;
  value: string;
  error: string | null;
  errorId: string;
  disabled: boolean;
  inputRef: Ref<HTMLInputElement>;
  onChange: (value: string) => void;
}

/** 项目 / 联调组名称。Enter 由弹窗卡片统一处理（见 `useNewProjectSubmit`）。 */
export function NameField({
  label,
  placeholder,
  value,
  error,
  errorId,
  disabled,
  inputRef,
  onChange,
}: NameFieldProps) {
  return (
    <div className="space-y-1">
      <span className="text-caption text-fg-subtle">{label}</span>
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        className={`${FIELD_TEXT_INPUT_CLASS} ${error ? FIELD_INVALID_CLASS : ""}`}
      />
      {error ? <FieldError id={errorId} message={error} /> : null}
    </div>
  );
}
