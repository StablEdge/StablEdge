import { useTranslation } from "react-i18next";
import type { PointerAnchor } from "../../shared/ui/overlay";
import { CHAT_DROPDOWN_OPTION, CHAT_DROPDOWN_OPTION_HOVER } from "./dropdownStyles";
import { CardOpenMenu } from "./chatCards/CardOpenMenu";
import { OpenMenuItems } from "./chatCards/OpenMenuItems";
import { useLinkOpenEntries } from "./chatCards/openMenuEntries";

const OPTION_CLASS = `${CHAT_DROPDOWN_OPTION} ${CHAT_DROPDOWN_OPTION_HOVER}`;
const DIVIDER_CLASS = "my-1 border-t border-line";
const OPTION_ICON_SIZE = 12;
const DEFAULT_TEST_ID = "chat-web-link-menu";

/**
 * 网址 ↗ 菜单：内置浏览器 / 系统浏览器 / 复制链接。对话正文链接、读取网页卡片、
 * 浏览器步骤共用；传 `contextAnchor` 时同一份菜单在右键位置弹出。
 */
export function OpenLinkMenu({
  href,
  testId = DEFAULT_TEST_ID,
  triggerClassName,
  contextAnchor,
  onContextClose,
}: {
  href: string;
  testId?: string;
  triggerClassName?: string;
  contextAnchor?: PointerAnchor | null;
  onContextClose?: () => void;
}) {
  const { t } = useTranslation("chat");
  const groups = useLinkOpenEntries(href);
  return (
    <CardOpenMenu
      title={t("link.openWithTitle", { url: href })}
      testId={testId}
      triggerClassName={triggerClassName}
      contextAnchor={contextAnchor}
      onContextClose={onContextClose}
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
