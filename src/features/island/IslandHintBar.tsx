import { useTranslation } from "react-i18next";
import type { IslandHint } from "./islandHint";
import { openIslandFromHint } from "./islandHint";

/**
 * 收起成小球后从小球旁边滑出的提示条（内容与出现时机见 `islandHint.ts`）。
 *
 * 整条就是一个按钮：点它展开胶囊，与点小球同一个动作。宽度由窗口几何决定
 * （宿主按工作区算出的 `hint` 布局 = 小球 + `HINT_WIDTH`），所以这里只负责占满剩余宽度。
 */
export function IslandHintBar({ hint }: { hint: IslandHint }) {
  const { t } = useTranslation("shell");
  const label = t(hint.kind === "attention" ? "island.hint.attention" : "island.hint.reply");

  return (
    <button
      type="button"
      className="sd-island-hint"
      data-kind={hint.kind}
      title={t("island.hint.open")}
      onClick={openIslandFromHint}
    >
      <span className="sd-island-hint__dot" aria-hidden="true" />
      <span className="sd-island-hint__body">
        <span className="sd-island-hint__label">{label}</span>
        {hint.text ? <span className="sd-island-hint__text">{hint.text}</span> : null}
      </span>
    </button>
  );
}
