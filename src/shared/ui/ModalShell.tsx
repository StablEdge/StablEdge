import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useOverlayBrowserAvoidance } from "./overlay/browserAvoidance";
import {
  MODAL_BODY_CLASS,
  MODAL_CARD_CLASS,
  MODAL_FOOTER_CLASS,
  MODAL_OVERLAY_CLASS,
  MODAL_TITLE_CLASS,
} from "./modalConstants";
import { isTopOverlayLayer, overlayLayerProps, useOverlayLayerSeq } from "./overlay/overlayLayer";
import { modalLayerClassForTier, useOverlayTier } from "./overlay/overlayTier";

const ESCAPE_KEY = "Escape";

export function ModalRoot({
  children,
  onClose,
  labelledBy,
  dismissible = true,
  layerClassName,
}: {
  children: ReactNode;
  onClose: () => void;
  labelledBy: string;
  /** 为 false 时禁用 Escape、遮罩点击等非业务按钮关闭方式。 */
  dismissible?: boolean;
  /** 遮罩层级 class；不传时按打开位置取：主界面 `z-modal`，浮层里 `z-modal-raised`。 */
  layerClassName?: string;
}) {
  // 从浮层里打开时自动抬到浮层之上，遮罩才能把浮层一起盖住、虚化。
  const tierLayerClass = modalLayerClassForTier(useOverlayTier());
  const dialogRef = useRef<HTMLDivElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  // 登记为一层：从浮层里打开时，弹窗里的点击 / Esc 不再把下面的浮层当成「外部」关掉。
  const layerSeq = useOverlayLayerSeq(true);

  // 本壳一经挂载即视为打开；原生子 WebView 会盖住遮罩与卡片。
  useOverlayBrowserAvoidance(true);

  useEffect(() => {
    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const dialog = dialogRef.current;
    if (dialog && !dialog.contains(document.activeElement)) {
      dialog.focus();
    }

    return () => {
      previouslyFocusedRef.current?.focus();
    };
  }, []);

  useEffect(() => {
    if (!dismissible) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      // Esc 只关最上层：弹窗里又开了下拉时先关下拉。
      if (event.key === ESCAPE_KEY && isTopOverlayLayer(layerSeq)) onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [dismissible, layerSeq, onClose]);

  return createPortal(
    <div
      ref={dialogRef}
      {...overlayLayerProps(layerSeq)}
      // 从标题栏浮层里打开时，合成事件沿组件树冒到标题栏的拖拽处理器；缺这个标记，在弹窗里
      // 按下鼠标会被当成拖窗口，拖拽夺走鼠标捕获后确认按钮的 click 不会触发。
      data-window-control="true"
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      tabIndex={-1}
      className={`${MODAL_OVERLAY_CLASS} ${layerClassName ?? tierLayerClass}`}
      onKeyDown={(event) => {
        // 焦点在弹窗内时就地处理 Esc 并拦住：React 合成事件会沿组件树冒到打开它的浮层，
        // 浮层处理器拦下事件后，挂在 document 上的监听就收不到了。
        if (event.key !== ESCAPE_KEY) return;
        event.stopPropagation();
        // 弹窗里又开了下拉时，下拉里的 Esc 也会沿组件树冒到这里：只有自己是最上层才关。
        if (dismissible && isTopOverlayLayer(layerSeq)) onClose();
      }}
      onMouseDown={(event) => {
        if (dismissible && event.target === event.currentTarget) onClose();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

/**
 * 居中弹窗外壳（遮罩 + 卡片 + 标题 + footer 按钮区）。
 *
 * 纯展示组件：不带任何业务语义与 i18n，文案全部由调用方传入，供设置页
 * 表单弹窗、指纹确认等复用（工程化要求 F1–F3：新弹窗优先沉淀 shared/ui）。
 * 点击遮罩触发 `onClose`；卡片内点击不冒泡关闭。
 */
export function ModalShell({
  title,
  children,
  footer,
  onClose,
  maxWidthClass = "max-w-md",
  cardClassName,
  titleClassName,
  dismissible = true,
  layerClassName,
}: {
  title: ReactNode;
  children: ReactNode;
  /** 底部操作区（通常为右对齐按钮组）；不传则不渲染。 */
  footer?: ReactNode;
  onClose: () => void;
  /** 卡片最大宽度的 Tailwind class（默认 `max-w-md`）。 */
  maxWidthClass?: string;
  /** 需要特殊信息架构的复杂弹窗可覆盖卡片、标题区与操作区样式。 */
  cardClassName?: string;
  titleClassName?: string;
  /** 为 false 时禁用 Escape 与遮罩点击关闭。 */
  dismissible?: boolean;
  /** 遮罩层级 class；不传按打开位置取（见 ModalRoot）。 */
  layerClassName?: string;
}) {
  const titleId = useId();

  return (
    <ModalRoot
      onClose={onClose}
      labelledBy={titleId}
      dismissible={dismissible}
      layerClassName={layerClassName}
    >
      <div className={`${cardClassName ?? MODAL_CARD_CLASS} ${maxWidthClass}`}>
        <h4 id={titleId} className={titleClassName ?? MODAL_TITLE_CLASS}>
          {title}
        </h4>
        {/* 自带卡片样式的调用方自己排版（含滚动区），这里不再套一层。 */}
        {cardClassName ? children : <div className={MODAL_BODY_CLASS}>{children}</div>}
        {footer && <div className={MODAL_FOOTER_CLASS}>{footer}</div>}
      </div>
    </ModalRoot>
  );
}
