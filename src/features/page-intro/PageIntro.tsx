import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SidebarTab } from "../../components/Layout/layoutPrefs";
import { buildIntroSetup, withIntroScene } from "./introScenes";
import { PageIntroShell } from "./PageIntroShell";
import {
  hasSeenPageIntro,
  introKindForTab,
  markPageIntroSeen,
  type PageIntroKind,
} from "./pageIntroSeen";

/**
 * 一级页首次进入的开场：远端控制、能力、自动化节点、待办任务各播一次，按账号记。
 * 叠在当前页内容区上方（父容器需 `relative`）；页面照常挂载，开场结束后整层卸载、不留遮挡。
 * 团队页有自己的卡通开场，这里不管。
 *
 * `onDone`：这一次播完（点了开场的按钮）时回调，页面导览据此接着弹。
 */
export function PageIntro({ activeTab, onDone }: { activeTab: SidebarTab; onDone?: () => void }) {
  const kind = introKindForTab(activeTab);
  if (!kind) return null;
  // 换页时用 key 重新挂载，各页的「这次是否要播」各自判断一次。
  return <PageIntroGate key={kind} kind={kind} onDone={onDone} />;
}

function PageIntroGate({ kind, onDone }: { kind: PageIntroKind; onDone?: () => void }) {
  const [open, setOpen] = useState(() => !hasSeenPageIntro(kind));
  if (!open) return null;
  return (
    <PageIntroPlayer
      kind={kind}
      onDone={() => {
        markPageIntroSeen(kind);
        setOpen(false);
        onDone?.();
      }}
    />
  );
}

function PageIntroPlayer({ kind, onDone }: { kind: PageIntroKind; onDone: () => void }) {
  const { t, i18n } = useTranslation(["pages", "kb"]);
  // 文案在开场开始时取一次；画面每帧不经过 React。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const setup = useMemo(() => buildIntroSetup(kind, t), [kind, i18n.language]);
  return withIntroScene(setup, (scene) => (
    <PageIntroShell
      scene={scene}
      copy={setup.copy}
      ctaPos={setup.ctaPos}
      aura={setup.aura}
      ctaMaxWidth={setup.ctaMaxWidth}
      onDone={onDone}
    />
  ));
}
