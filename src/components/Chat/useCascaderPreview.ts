import { useCallback, useEffect, useState } from "react";

/**
 * 模型级联面板的「选中 + 悬停预览」状态（交互稿 uiux-1105/model-picker）。
 *
 * - 选中：第一列是 `pickedCompany`（用户点过的厂商，打开时等于当前模型所在厂商），
 *   第二列是当前模型 `selectedKey`。两处一直铺选中底色。
 * - 预览：悬停非选中的厂商 → 第二列预览这家（`hoveredCompany`）；悬停非选中的模型 →
 *   第三列预览它的详情（`hoveredKey`）。悬停选中项本身不算预览（存 null）。
 * - 回退：指针进入第二列时第一列预览作废，进入第三列时第二列预览作废，离开面板全部作废。
 *   所以斜着往右下移、路过别家时不会把第二列换掉；想看别家的模型要先点那家。
 *
 * 第一列的厂商预览只在「点击展开」模式下用；缺省的「悬停展开」由 `useCascaderExpand` 用三角区判定
 * 直接 `pickCompany`，同样防斜移误触（Q-283）。
 */
export function useCascaderPreview(
  open: boolean,
  selectedKey: string,
  initialCompany: string | null,
) {
  const [pickedCompany, setPickedCompany] = useState<string | null>(initialCompany);
  const [hoveredCompany, setHoveredCompany] = useState<string | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  // 打开（或当前模型换家）时选中项回到当前模型所在厂商，预览清空。
  useEffect(() => {
    if (!open) return;
    setPickedCompany(initialCompany);
    setHoveredCompany(null);
    setHoveredKey(null);
  }, [open, initialCompany]);

  const hoverCompany = useCallback(
    (name: string) => {
      setHoveredCompany(name === pickedCompany ? null : name);
      setHoveredKey(null);
    },
    [pickedCompany],
  );
  const hoverModel = useCallback(
    (key: string) => setHoveredKey(key === selectedKey ? null : key),
    [selectedKey],
  );
  /**
   * 点厂商：成为第一列选中项，第二列固定显示它，当前模型不变。
   * 点模型时也用它：模型所在厂商成为选中项，第三列回到（新的）当前模型。
   */
  const pickCompany = useCallback((name: string) => {
    setPickedCompany(name);
    setHoveredCompany(null);
    setHoveredKey(null);
  }, []);
  const enterModelColumn = useCallback(() => setHoveredCompany(null), []);
  const enterDetailColumn = useCallback(() => setHoveredKey(null), []);
  const leavePanel = useCallback(() => {
    setHoveredCompany(null);
    setHoveredKey(null);
  }, []);

  return {
    pickedCompany,
    hoveredCompany,
    hoveredKey,
    /** 第二列显示哪家：悬停预览优先，否则选中厂商。 */
    shownCompany: hoveredCompany ?? pickedCompany,
    /** 第三列显示哪个模型：悬停预览优先，否则当前模型。 */
    shownKey: hoveredKey ?? (selectedKey || null),
    hoverCompany,
    hoverModel,
    pickCompany,
    enterModelColumn,
    enterDetailColumn,
    leavePanel,
  };
}
