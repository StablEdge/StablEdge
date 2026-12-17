import { createContext, useContext, useId, type ReactNode } from "react";
import { ICON_SLOT, SlotIcon } from "./icons";
import { MODAL_SURFACE_CLASS, SURFACE_SIZE_CLASS, type AppModalVariant } from "./modalConstants";
import { ModalRoot } from "./ModalShell";

const AppModalContext = createContext<{
  titleId: string;
  onClose: () => void;
  dismissible: boolean;
} | null>(null);

function useAppModalContext() {
  const context = useContext(AppModalContext);
  if (!context) {
    throw new Error("AppModal 组合组件必须在 <AppModal> 内使用");
  }
  return context;
}

/**
 * StableEdge 标准模态容器。
 *
 * compact：确认、提示等小型弹窗。
 * form：设置、创建、编辑等表单弹窗。
 * workspace：文件树、预览、编辑器等大型工作区弹窗。
 */
export function AppModal({
  children,
  onClose,
  onLightDismiss,
  variant = "form",
  dismissible = true,
  className,
  widthClassName,
  heightClassName,
  layerClassName,
}: {
  children: ReactNode;
  onClose: () => void;
  /**
   * Escape / 点击遮罩。缺省等于 `onClose`。
   * 系统对话框打开时主窗口失焦常会误触这两条，业务可换成空操作；右上角关闭仍走 `onClose`。
   */
  onLightDismiss?: () => void;
  variant?: AppModalVariant;
  dismissible?: boolean;
  className?: string;
  widthClassName?: string;
  heightClassName?: string;
  /** 遮罩层级 class，透传给 ModalRoot；不传按打开位置取（浮层里自动抬到浮层之上）。 */
  layerClassName?: string;
}) {
  const titleId = useId();
  const size = SURFACE_SIZE_CLASS[variant];
  const lightDismiss = onLightDismiss ?? onClose;

  return (
    <AppModalContext.Provider value={{ titleId, onClose, dismissible }}>
      <ModalRoot
        onClose={lightDismiss}
        labelledBy={titleId}
        dismissible={dismissible}
        layerClassName={layerClassName}
      >
        <div
          className={`flex max-h-full max-w-[92vw] flex-col overflow-hidden ${MODAL_SURFACE_CLASS} ${
            widthClassName ?? size.width
          } ${heightClassName ?? size.height} ${className ?? ""}`}
        >
          {children}
        </div>
      </ModalRoot>
    </AppModalContext.Provider>
  );
}

export function AppModalHeader({
  title,
  titleAside,
  description,
  icon,
  meta,
  children,
  closeAside,
  showClose = true,
  closeLabel,
  className,
  padded = true,
  elevated = false,
}: {
  title: ReactNode;
  /** 与标题同一行、跟在标题后面的内容（状态标签等）；给了之后标题单行显示，过长截断。 */
  titleAside?: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  meta?: ReactNode;
  children?: ReactNode;
  /** 放在右上角关闭按钮下方、靠右对齐的内容（如插件详情的能力图标）。 */
  closeAside?: ReactNode;
  showClose?: boolean;
  closeLabel?: string;
  className?: string;
  padded?: boolean;
  elevated?: boolean;
}) {
  const { titleId, dismissible } = useAppModalContext();
  const close = showClose && dismissible ? <AppModalCloseButton label={closeLabel} /> : null;

  return (
    <div
      className={`flex items-start gap-3 ${elevated ? "bg-surface-elevated" : ""} ${
        padded ? "px-5 py-4" : ""
      } ${className ?? ""}`}
    >
      {icon && (
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-active text-fg-secondary">
          {icon}
        </div>
      )}
      <div className="min-w-0 flex-1">
        {titleAside ? (
          <div className="flex min-h-8 min-w-0 items-center gap-3">
            <h3 id={titleId} className="min-w-0 truncate text-subtitle font-semibold text-fg">
              {title}
            </h3>
            {titleAside}
          </div>
        ) : (
          <h3 id={titleId} className="text-subtitle font-semibold text-fg">
            {title}
          </h3>
        )}
        {description && <div className="mt-1 text-caption text-fg-muted">{description}</div>}
        {children}
        {meta && <div className="mt-2 text-caption text-fg-subtle">{meta}</div>}
      </div>
      {closeAside ? (
        <div className="flex shrink-0 flex-col items-end gap-1">
          {close}
          {closeAside}
        </div>
      ) : (
        close
      )}
    </div>
  );
}

export function AppModalCloseButton({ label = "Close" }: { label?: string }) {
  const { onClose } = useAppModalContext();

  return (
    <button
      type="button"
      onClick={onClose}
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-secondary"
      aria-label={label}
      title={label}
    >
      <SlotIcon slot={ICON_SLOT.MODAL_CLOSE} size={16} />
    </button>
  );
}

export function AppModalBody({
  children,
  className,
  padded = true,
  scrollable = true,
}: {
  children: ReactNode;
  className?: string;
  padded?: boolean;
  scrollable?: boolean;
}) {
  return (
    <div
      className={`min-h-0 flex-1 ${scrollable ? "overflow-auto" : "overflow-hidden"} ${
        padded ? "px-5 py-4" : ""
      } ${className ?? ""}`}
    >
      {children}
    </div>
  );
}

export function AppModalSidebar({
  children,
  className,
  widthClassName = "w-64",
}: {
  children: ReactNode;
  className?: string;
  widthClassName?: string;
}) {
  return (
    <aside
      className={`flex shrink-0 flex-col bg-surface-elevated/70 ${widthClassName} ${
        className ?? ""
      }`}
    >
      {children}
    </aside>
  );
}

export function AppModalFooter({
  children,
  className,
  align = "end",
}: {
  children: ReactNode;
  className?: string;
  align?: "end" | "between";
}) {
  return (
    <div
      className={`flex flex-wrap ${
        align === "between" ? "items-center justify-between" : "justify-end"
      } gap-3 px-5 py-3.5 ${className ?? ""}`}
    >
      {children}
    </div>
  );
}
