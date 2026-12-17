import { useTranslation } from "react-i18next";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { MEMORY_SCOPE_TONES } from "./constants";
import { memoryTierLabelKey, type MemoryTier } from "./memoryTier";

/** 记忆档位徽标：「项目 · 深刻记忆」这类，范围决定颜色。 */
export function MemoryTierTag({ tier }: { tier: MemoryTier }) {
  const { t } = useTranslation("chat");
  return (
    <ToneTag tone={MEMORY_SCOPE_TONES[tier.scope]} className="font-sans">
      {t(memoryTierLabelKey(tier))}
    </ToneTag>
  );
}
