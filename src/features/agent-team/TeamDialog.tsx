import type { ReactNode } from "react";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";

/** 团队页的编辑 / 详情弹窗：统一走共享的 `AppModal`，这里只收拢团队页的用法。 */
export function TeamDialog({
  title,
  subtitle,
  icon,
  footer,
  wide = false,
  closeLabel,
  onClose,
  children,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <AppModal
      onClose={onClose}
      variant={wide ? "workspace" : "form"}
      heightClassName={wide ? "" : undefined}
    >
      <AppModalHeader
        title={title}
        description={subtitle}
        icon={icon}
        closeLabel={closeLabel}
        className="border-b border-line"
      />
      <AppModalBody>{children}</AppModalBody>
      {footer && (
        <AppModalFooter align="between" className="border-t border-line">
          {footer}
        </AppModalFooter>
      )}
    </AppModal>
  );
}
