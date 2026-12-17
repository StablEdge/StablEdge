import { useTranslation } from "react-i18next";
import type { PointerAnchor } from "../../../shared/ui/overlay";
import { CHAT_DROPDOWN_OPTION, CHAT_DROPDOWN_OPTION_HOVER } from "../dropdownStyles";
import { CardOpenMenu } from "./CardOpenMenu";
import { OpenMenuItems } from "./OpenMenuItems";
import { useFileOpenEntries, type FileOpenOptions } from "./openMenuEntries";

const OPTION_CLASS = `${CHAT_DROPDOWN_OPTION} ${CHAT_DROPDOWN_OPTION_HOVER}`;
const DIVIDER_CLASS = "my-1 border-t border-line";
const OPTION_ICON_SIZE = 12;

/**
 * 路径右侧 ↗：内置编辑器 + 系统默认程序 + 系统浏览器（网页文件）+ 在文件夹中显示 +
 * 复制路径 + 本机探测到的外部程序（代码编辑器可定位到行；WPS / Office 只对匹配的文档
 * 类型出现）。传入 `contextAnchor` 时同一份菜单也在右键位置弹出。
 */
export function OpenInEditorMenu({
  contextAnchor,
  onContextClose,
  ...options
}: FileOpenOptions & {
  contextAnchor?: PointerAnchor | null;
  onContextClose?: () => void;
}) {
  const { t } = useTranslation("chat");
  const { groups, load } = useFileOpenEntries(options);
  return (
    <CardOpenMenu
      title={t("tool.openInEditorTitle", { path: options.path })}
      testId="file-card-open-menu"
      triggerClassName="ml-auto"
      contextAnchor={contextAnchor}
      onContextClose={onContextClose}
      onOpen={load}
    >
      {(close) => (
        <OpenMenuItems
          groups={groups}
          close={close}
          itemClassName={OPTION_CLASS}
          dividerClassName={DIVIDER_CLASS}
          iconSize={OPTION_ICON_SIZE}
        />
      )}
    </CardOpenMenu>
  );
}
