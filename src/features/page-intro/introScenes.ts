/**
 * 四段开场的文案装配：把 i18n 文案组装成各场景要的标签，并给出外壳的构图参数。
 * 场景对象按语言 memo 一次，每帧不经过 React。
 */
import type { TFunction } from "i18next";
import type { IntroCopy, IntroCtaPos } from "./PageIntroShell";
import { PAGE_INTRO_KIND, type PageIntroKind } from "./pageIntroSeen";
import type { IntroScene } from "./useSceneLoop";
import {
  ABILITY_INTRO_SHOW_CLI,
  abilityCategories,
  abilityWheel,
  createAbilityScene,
} from "./scenes/abilityScene";
import { AUTOMATION_NODES, createAutomationScene } from "./scenes/automationScene";
import {
  ISSUES_CTA_MAX_WIDTH,
  ISSUE_POOL,
  ISSUE_STATES,
  createIssuesScene,
  type IssueSource,
  type IssueWhen,
} from "./scenes/issuesScene";
import { REMOTE_CHANNELS, createRemoteScene } from "./scenes/remoteScene";

/** 各场景对象的具体类型：私有数据类型各不相同，按开场种类一一对应。 */
interface IntroSceneOf {
  remote: ReturnType<typeof createRemoteScene>;
  ability: ReturnType<typeof createAbilityScene>;
  automation: ReturnType<typeof createAutomationScene>;
  issues: ReturnType<typeof createIssuesScene>;
}

interface IntroSetupBase {
  copy: IntroCopy;
  ctaPos: IntroCtaPos;
  aura: string;
  ctaMaxWidth?: string;
}

/** 按开场种类区分的联合：每个条目的 scene 和它的私有数据类型绑定。 */
export type IntroSetup = {
  [K in PageIntroKind]: IntroSetupBase & { kind: K; scene: IntroSceneOf[K] };
}[PageIntroKind];

type IntroSetupOf<K extends PageIntroKind> = Extract<IntroSetup, { kind: K }>;

/** 外壳不关心场景私有数据，只透传：按种类收窄后把具体的场景交给泛型回调。 */
export function withIntroScene<R>(setup: IntroSetup, render: <D>(scene: IntroScene<D>) => R): R {
  switch (setup.kind) {
    case PAGE_INTRO_KIND.REMOTE:
      return render(setup.scene);
    case PAGE_INTRO_KIND.ABILITY:
      return render(setup.scene);
    case PAGE_INTRO_KIND.AUTOMATION:
      return render(setup.scene);
    case PAGE_INTRO_KIND.ISSUES:
      return render(setup.scene);
  }
}

const P = "pageIntro";
const brand = (pct: number) => `color-mix(in srgb, var(--wna-primary) ${pct}%, transparent)`;
const light = (pct: number) => `color-mix(in srgb, var(--brand-300) ${pct}%, transparent)`;

const AURA: Record<PageIntroKind, string> = {
  remote: `radial-gradient(35% 40% at 70% 50%, ${brand(35)}, transparent 70%), radial-gradient(25% 30% at 85% 25%, ${light(28)}, transparent 70%)`,
  ability: `radial-gradient(38% 30% at 50% 42%, ${brand(22)}, transparent 70%), radial-gradient(30% 24% at 64% 48%, ${light(18)}, transparent 70%)`,
  automation: `radial-gradient(40% 30% at 60% 65%, ${light(28)}, transparent 70%), radial-gradient(30% 25% at 85% 60%, ${brand(25)}, transparent 70%)`,
  issues: `radial-gradient(35% 40% at 72% 40%, ${light(18)}, transparent 70%), radial-gradient(35% 35% at 80% 75%, ${brand(22)}, transparent 70%)`,
};

/** 渠道显示名沿用远端控制页（kb 命名空间）的现成文案。 */
const CHANNEL_NAME_KEY: Record<(typeof REMOTE_CHANNELS)[number]["id"], string> = {
  lark: "kb:channel.providerName.lark",
  dingtalk: "kb:channel.providerName.dingtalk",
  wecom: "kb:channel.providerName.wecom",
  wechat: "kb:channel.providerName.wechat",
  qq: "kb:channel.providerName.qq",
  slack: "kb:channel.providerName.slack",
  discord: "kb:channel.flow.discord.name",
  telegram: "kb:channel.providerName.telegram",
  webhook: "kb:channel.providerName.webhook",
};

/** 状态名、来源名沿用待办页（pages 命名空间 issues.*）的现成文案。 */
const STATE_KEY = {
  pending: "issues.intake.state.pending",
  queued: "issues.status.queued",
  running: "issues.status.running",
  review: "issues.status.awaiting_review",
  ended: "issues.status.ended",
} as const;
const WHEN: readonly IssueWhen[] = ["justNow", "min3", "min10", "min25", "hour1", "yesterday"];

function remoteSetup(t: TFunction): IntroSetupOf<typeof PAGE_INTRO_KIND.REMOTE> {
  return {
    kind: PAGE_INTRO_KIND.REMOTE,
    scene: createRemoteScene({
      phone: t(`${P}.remote.phone`),
      computer: t(`${P}.remote.computer`),
      channels: REMOTE_CHANNELS.map((c) => t(CHANNEL_NAME_KEY[c.id])),
    }),
    copy: {
      kicker: t(`${P}.remote.kicker`),
      titleLead: t(`${P}.remote.titleLead`),
      titleEm: t(`${P}.remote.titleEm`),
      subtitle: t(`${P}.remote.subtitle`),
      meta: t(`${P}.remote.meta`, { count: REMOTE_CHANNELS.length }),
      cta: t(`${P}.remote.cta`),
    },
    ctaPos: "left",
    aura: AURA.remote,
  };
}

function abilitySetup(
  t: TFunction,
  showCli: boolean,
): IntroSetupOf<typeof PAGE_INTRO_KIND.ABILITY> {
  const catText = (cat: string) => t(`${P}.ability.cat.${cat}`);
  return {
    kind: PAGE_INTRO_KIND.ABILITY,
    scene: createAbilityScene({
      kicker: t(`${P}.ability.kicker`),
      lead: t(`${P}.ability.lead`),
      enabled: t(`${P}.ability.enabled`),
      wheel: abilityWheel(showCli).map((it) => ({
        cat: it.cat,
        text: it.name ?? t(`${P}.ability.item.${it.key}`),
      })),
      cats: abilityCategories(showCli).map((cat) => ({ cat, text: catText(cat) })),
    }),
    copy: {
      subtitle: t(showCli ? `${P}.ability.subtitleWithCli` : `${P}.ability.subtitle`),
      cta: t(`${P}.ability.cta`),
    },
    ctaPos: "bottom",
    aura: AURA.ability,
  };
}

function automationSetup(t: TFunction): IntroSetupOf<typeof PAGE_INTRO_KIND.AUTOMATION> {
  const nodes = Object.fromEntries(
    AUTOMATION_NODES.map((nd) => [
      nd.id,
      {
        title: t(`${P}.automation.node.${nd.id}.title`),
        sub: t(`${P}.automation.node.${nd.id}.sub`),
      },
    ]),
  ) as Parameters<typeof createAutomationScene>[0]["nodes"];
  return {
    kind: PAGE_INTRO_KIND.AUTOMATION,
    scene: createAutomationScene({ nodes }),
    copy: {
      kicker: t(`${P}.automation.kicker`),
      titleLead: t(`${P}.automation.titleLead`),
      titlePre: t(`${P}.automation.titlePre`),
      titleEm: t(`${P}.automation.titleEm`),
      subtitle: t(`${P}.automation.subtitle`),
      cta: t(`${P}.automation.cta`),
    },
    ctaPos: "topLeft",
    aura: AURA.automation,
  };
}

function issuesSetup(t: TFunction): IntroSetupOf<typeof PAGE_INTRO_KIND.ISSUES> {
  const sources = Object.fromEntries(
    ISSUE_POOL.map(([, src]) => [src, t(`issues.intake.source.${src}`)]),
  ) as Record<IssueSource, string>;
  return {
    kind: PAGE_INTRO_KIND.ISSUES,
    scene: createIssuesScene({
      stats: [
        t(`${P}.issues.stat.needsMe`),
        t(`${P}.issues.stat.dispatched`),
        t(`${P}.issues.stat.done`),
      ],
      states: Object.fromEntries(ISSUE_STATES.map((s) => [s, t(STATE_KEY[s])])) as Record<
        (typeof ISSUE_STATES)[number],
        string
      >,
      sources,
      titles: Object.fromEntries(
        ISSUE_POOL.map(([key]) => [key, t(`${P}.issues.item.${key}`)]),
      ) as Record<(typeof ISSUE_POOL)[number][0], string>,
      when: Object.fromEntries(WHEN.map((w) => [w, t(`${P}.issues.when.${w}`)])) as Record<
        IssueWhen,
        string
      >,
    }),
    copy: {
      kicker: t(`${P}.issues.kicker`),
      titleLead: t(`${P}.issues.titleLead`),
      titleEm: t(`${P}.issues.titleEm`),
      subtitle: t(`${P}.issues.subtitle`),
      meta: t(`${P}.issues.meta`),
      cta: t(`${P}.issues.cta`),
    },
    ctaPos: "left",
    aura: AURA.issues,
    ctaMaxWidth: ISSUES_CTA_MAX_WIDTH,
  };
}

export function buildIntroSetup(
  kind: PageIntroKind,
  t: TFunction,
  showCli: boolean = ABILITY_INTRO_SHOW_CLI,
): IntroSetup {
  switch (kind) {
    case PAGE_INTRO_KIND.REMOTE:
      return remoteSetup(t);
    case PAGE_INTRO_KIND.ABILITY:
      return abilitySetup(t, showCli);
    case PAGE_INTRO_KIND.AUTOMATION:
      return automationSetup(t);
    case PAGE_INTRO_KIND.ISSUES:
      return issuesSetup(t);
  }
}
