import { forwardRef, useState, type InputHTMLAttributes } from "react";
import { useTranslation } from "react-i18next";
import { Eye, EyeOff } from "./icons";

const TOGGLE_ICON_SIZE = 14;
const TOGGLE_CLASS =
  "absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-secondary disabled:opacity-40";
/** WebView2（Edge 内核）给密码框自带一个显示按钮，和我们的切换按钮重复，藏掉。 */
const INPUT_CLASS = "pr-8 [&::-ms-reveal]:hidden";

export interface SecretInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  /** 外层容器 class（默认占满宽度）。`className` 作用在输入框本身。 */
  wrapperClassName?: string;
}

/**
 * 密码框加「显示 / 隐藏」切换：默认隐藏，点眼睛图标看自己填的是什么，再点一次收起。
 * 只改显示方式，不改值，也不把值写到别处。
 */
export const SecretInput = forwardRef<HTMLInputElement, SecretInputProps>(function SecretInput(
  { wrapperClassName, className, disabled, ...props },
  ref,
) {
  const { t } = useTranslation("common");
  const [visible, setVisible] = useState(false);
  const label = t(visible ? "secretInput.hide" : "secretInput.show");
  return (
    <div className={`relative min-w-0 ${wrapperClassName ?? "w-full"}`}>
      <input
        {...props}
        ref={ref}
        type={visible ? "text" : "password"}
        disabled={disabled}
        className={`${className ?? ""} ${INPUT_CLASS}`}
      />
      <button
        type="button"
        aria-label={label}
        title={label}
        disabled={disabled}
        onClick={() => setVisible((shown) => !shown)}
        className={TOGGLE_CLASS}
      >
        {visible ? (
          <EyeOff size={TOGGLE_ICON_SIZE} aria-hidden="true" />
        ) : (
          <Eye size={TOGGLE_ICON_SIZE} aria-hidden="true" />
        )}
      </button>
    </div>
  );
});
