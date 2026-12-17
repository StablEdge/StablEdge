import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { THREAD_TITLE_MAX_LENGTH } from "../../stores/chatActions/threadConstants";
import { useIslandEscapeLayer } from "./islandEscape";
import { ISLAND_SWITCHER_RENAME_CLASS } from "./islandSwitcherConstants";

/**
 * 切换列表里的行内重命名：Enter / 失焦提交，Esc 取消。
 *
 * Esc 在这里就地拦住（`stopPropagation`）：否则会冒到 document 上，把外面的切换列表一起关掉；
 * 胶囊的「Esc 收起」由 `islandEscape` 的层栈挡住。提交 / 取消只生效一次——卸载时可能还会补一次
 * blur，不能把「取消」变成「提交」。
 */
export function IslandThreadRenameInput({
  initialTitle,
  onSubmit,
  onDone,
}: {
  initialTitle: string;
  onSubmit: (title: string) => void;
  onDone: () => void;
}) {
  const { t } = useTranslation("workspace");
  const [draft, setDraft] = useState(initialTitle);
  const settled = useRef(false);

  const finish = (commit: boolean) => {
    if (settled.current) return;
    settled.current = true;
    const next = draft.trim();
    if (commit && next && next !== initialTitle.trim()) onSubmit(next);
    onDone();
  };
  useIslandEscapeLayer(true, () => finish(false));

  return (
    <input
      autoFocus
      value={draft}
      maxLength={THREAD_TITLE_MAX_LENGTH}
      aria-label={t("thread.rename")}
      className={ISLAND_SWITCHER_RENAME_CLASS}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          finish(false);
        }
      }}
    />
  );
}
