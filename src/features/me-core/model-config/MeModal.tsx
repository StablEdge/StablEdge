import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";

/**
 * 模型配置的添加 / 编辑服务商窗口：公共 `AppModal`（form 宽，居中，层级、遮罩、Esc、内置浏览器
 * 让位都由公共弹层负责），高度跟着窗口走，正文在窗内滚动，底部只放「取消」「保存」。
 * 用户 12-12 定：不用侧滑抽屉，也不另写 fixed 层（P-001：自写层盖住了标题栏和窗口按钮）。
 */
export const ME_MODAL_FIT_HEIGHT = "h-auto max-h-[85vh]";

export function MeModal({
  title,
  subtitle,
  icon,
  titleAside,
  footer,
  onClose,
  children,
  testId,
  fitContent = false,
}: {
  title: string;
  subtitle?: string | null;
  icon?: ReactNode;
  /** 跟在标题后面的状态（服务商异常时的红点灰字）。 */
  titleAside?: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  testId?: string;
  /**
   * 高度跟着内容走、最高约窗口的 85%，超出时整窗正文一起滚（服务商详情，用户 12-13 16:06）。
   * 不传时仍拉满窗口高度。
   */
  fitContent?: boolean;
}) {
  const { t } = useTranslation("settings");
  return (
    <AppModal
      onClose={onClose}
      variant="form"
      heightClassName={fitContent ? ME_MODAL_FIT_HEIGHT : "h-full"}
    >
      <div data-testid={testId} className="flex min-h-0 flex-1 flex-col">
        <AppModalHeader
          title={title}
          description={subtitle || undefined}
          icon={icon}
          titleAside={titleAside || undefined}
          closeLabel={t("meCore.cfg.close")}
        />
        <AppModalBody className="flex flex-col gap-6">{children}</AppModalBody>
        {footer ? <AppModalFooter className="border-t border-line">{footer}</AppModalFooter> : null}
      </div>
    </AppModal>
  );
}
