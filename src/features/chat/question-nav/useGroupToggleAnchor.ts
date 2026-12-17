/**
 * 点组行展开 / 收起时记下被点组行在可视区里的位置，供 useNavPlacement 在新布局里钉住它。
 *
 * 展开 / 收起会换新行布局，useNavPlacement 原本随之按 follow 把当前项滚进可视区：用户把导航
 * 滚到远处去点一个组时，导航会被拽回当前项，被点的组行从光标下移走（11-21 dev 实测从 995
 * 拽到 714）。这里只记位置、不改滚动；钉位与跳过那次 reveal 由 useNavPlacement 做。
 */
import { useCallback, useRef } from "react";
import { groupRowTop, type NavRowLayout } from "./navRowLayout";

export interface NavToggleAnchor {
  /** 被点的组（组首问题 id）。 */
  groupId: string;
  /** 点击时组行顶边距导航可视区顶的距离。 */
  viewTop: number;
}

export interface GroupToggleAnchor {
  /** 引用恒定：记下锚点再切换展开态，参数与 useNavRowModel.toggleGroup 相同。 */
  toggle: (groupId: string, expanded: boolean) => void;
  /** 待消费的锚点；useNavPlacement 在新布局里用掉后清空。 */
  anchorRef: React.RefObject<NavToggleAnchor | null>;
}

export function useGroupToggleAnchor(
  navRef: React.RefObject<HTMLElement | null>,
  layout: NavRowLayout,
  toggleGroup: (groupId: string, expanded: boolean) => void,
): GroupToggleAnchor {
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const anchorRef = useRef<NavToggleAnchor | null>(null);

  const toggle = useCallback(
    (groupId: string, expanded: boolean) => {
      const nav = navRef.current;
      const top = groupRowTop(layoutRef.current, groupId);
      anchorRef.current = nav && top !== null ? { groupId, viewTop: top - nav.scrollTop } : null;
      toggleGroup(groupId, expanded);
    },
    [navRef, toggleGroup],
  );

  return { toggle, anchorRef };
}
