import { useEffect, useState, type RefObject } from "react";

/** 对话内查找命中时 useConversationFindReveal 打在 segment 元素上的属性。 */
const FIND_ACTIVE_ATTR = "data-conversation-find-active";

/** 提示条（`NoticeStrip`）是否正被对话内查找命中：监听 segment 元素上的命中属性。 */
export function useNoticeFindActive(ref: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const [findActive, setFindActive] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!enabled || !node) return;
    const sync = () => setFindActive(node.getAttribute(FIND_ACTIVE_ATTR) === "true");
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(node, { attributes: true, attributeFilter: [FIND_ACTIVE_ATTR] });
    return () => observer.disconnect();
  }, [enabled, ref]);
  return findActive;
}
