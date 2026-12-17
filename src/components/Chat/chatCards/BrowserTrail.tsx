import { useState, type ComponentType } from "react";
import {
  ArrowLeftRight,
  Camera,
  Code,
  FileText,
  Globe,
  KeyRound,
  Keyboard,
  Layers,
  LogIn,
  MousePointerClick,
  Share2,
  X,
} from "../../../shared/ui/icons";
import { useToolLabel } from "../../../entities/tool-label";
import { isWebUrl } from "../../../features/chat-peek/openFromChat";
import { OpenLinkMenu } from "../OpenLinkMenu";
import { siteOrigin } from "../siteFavicon";
import { SiteLinkBadge } from "../../../features/chat/surface/LinkIconBadge";
import { useCardContextMenu } from "./CardOpenMenu";
import {
  TOOL_ICON_SIZE_SMALL,
  TOOL_NAME_BROWSER,
  TOOL_STATUS_RUNNING,
  TOOL_STATUS_SUCCESS,
} from "../constants";
import { ImageToolCallCard } from "./ImageToolCallCard";
import { truncateToolOutput } from "./truncateToolOutput";
import { displayToolOutput } from "../../../features/chat/tool-output/toolOutputDisplay";
import { tChat } from "../../../i18n/t";
import { Collapse } from "../../../shared/ui/Collapse";
import {
  extractJsonNumber,
  extractJsonString,
  isFailedToolStatus,
  parseActionName,
  ToolStatusIcon,
  type ToolCallStatus,
} from "./ToolCallCards";
import { extractToolImagePaths } from "./toolImages";

export type BrowserTrailStep = {
  toolCallId: string;
  input: string;
  output?: string;
  status: ToolCallStatus;
};

type IconComponent = ComponentType<{ size?: number; className?: string }>;

export const BROWSER_STEP_MENU_TEST_ID = "browser-step-open-menu";
/** 这些动作的 url 入参就是它打开的网站，可跳转。 */
const URL_ACTIONS: ReadonlySet<string> = new Set(["open", "navigate"]);

const ACTION_ICONS: Record<string, IconComponent> = {
  open: Globe,
  navigate: Globe,
  click: MousePointerClick,
  type: Keyboard,
  text: FileText,
  js: Code,
  screenshot: Camera,
  tabs: Layers,
  switch_tab: ArrowLeftRight,
  close_tab: X,
  close: X,
  login: LogIn,
  fill_generated_password: KeyRound,
  set_login_sharing: Share2,
};

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

function stepDetail(action: string, input: string): string {
  const pick = (key: string) => extractJsonString(input, key);
  switch (action) {
    case "open":
    case "navigate":
      return pick("url");
    case "type": {
      const text = pick("text");
      return [pick("selector"), text ? `“${text}”` : ""].filter(Boolean).join(" ");
    }
    case "text":
      return pick("selector") || pick("target");
    case "js":
      return pick("script").split("\n")[0] ?? "";
    case "switch_tab":
    case "close_tab":
      return pick("tab_id") || String(extractJsonNumber(input, "tab_id") ?? "");
    case "fill_generated_password":
      return pick("username");
    default:
      return pick("selector") || pick("url");
  }
}

function BrowserStep({ step }: { step: BrowserTrailStep }) {
  const toolName = useToolLabel();
  const action = extractJsonString(step.input, "action");
  const Icon = ACTION_ICONS[action] ?? Globe;
  const label = parseActionName(step.input) || toolName(TOOL_NAME_BROWSER, action);
  const detail = stepDetail(action, step.input);
  const isScreenshot = action === "screenshot";
  const failed = isFailedToolStatus(step.status);
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const expanded = userExpanded ?? failed;
  const shownOutput = displayToolOutput(TOOL_NAME_BROWSER, step.input, step.output, tChat);
  const canExpand = !!shownOutput && (!isScreenshot || failed);
  const url = URL_ACTIONS.has(action) ? extractJsonString(step.input, "url") : "";
  const linkable = isWebUrl(url);
  const origin = linkable ? siteOrigin(url) : null;
  const contextMenu = useCardContextMenu(linkable);

  return (
    <div data-testid="browser-trail-step" className="relative">
      <span className="absolute -left-4 top-1.5 h-[0.4375rem] w-[0.4375rem] rounded-full bg-chat-hover" />
      <div
        className="flex min-w-0 max-w-full items-center gap-1"
        onContextMenu={contextMenu.onContextMenu}
      >
        <button
          type="button"
          disabled={!canExpand}
          onClick={() => setUserExpanded(!expanded)}
          className="flex min-w-0 max-w-full items-center gap-1.5 rounded py-0.5 text-left text-caption text-fg-secondary enabled:hover:text-fg"
        >
          <Icon size={TOOL_ICON_SIZE_SMALL} className="shrink-0 text-fg-subtle" />
          <span className="shrink-0">{label}</span>
          {detail && origin && <SiteLinkBadge origin={origin} />}
          {detail && <span className="truncate font-mono text-fg-muted">{detail}</span>}
          <ToolStatusIcon status={step.status} className="shrink-0" />
        </button>
        {linkable && (
          <OpenLinkMenu
            href={url}
            testId={BROWSER_STEP_MENU_TEST_ID}
            contextAnchor={contextMenu.anchor}
            onContextClose={contextMenu.close}
          />
        )}
      </div>
      <Collapse open={canExpand && expanded}>
        <div
          className={`mb-1 max-h-40 overflow-auto font-mono text-caption break-all whitespace-pre-wrap ${failed ? "text-danger" : "text-fg-muted"}`}
        >
          {truncateToolOutput(shownOutput)}
        </div>
      </Collapse>
      {isScreenshot && step.status === TOOL_STATUS_SUCCESS && (
        <div className="mt-1 mb-1.5">
          <ImageToolCallCard
            label={label}
            paths={extractToolImagePaths("browser", step.input, step.output)}
            output={step.output}
            status={step.status}
            hideLabel
          />
        </div>
      )}
    </div>
  );
}

/**
 * 连续的浏览器调用画成一条步骤线而不是一叠卡片：顶部是地球 + 当前站点，
 * 左侧竖线串起每一步（动作图标 · 名称 · 目标 · 状态），点开看该步产物；
 * 截图步骤直接把图挂在线上。
 */
export function BrowserTrail({ steps }: { steps: BrowserTrailStep[] }) {
  const toolName = useToolLabel();
  let host = "";
  for (const step of steps) {
    const action = extractJsonString(step.input, "action");
    if (action === "open" || action === "navigate") {
      const url = extractJsonString(step.input, "url");
      if (url) host = hostOf(url);
    }
  }
  const running = steps.some((step) => step.status === TOOL_STATUS_RUNNING);

  return (
    <div data-testid="browser-trail" className="text-caption">
      <div className="flex items-center gap-1.5 py-0.5 text-fg-subtle">
        <Globe
          size={TOOL_ICON_SIZE_SMALL}
          className={running ? "text-chat-status-run" : undefined}
        />
        <span>{toolName(TOOL_NAME_BROWSER)}</span>
        {host && <span className="truncate font-mono text-fg-muted">{host}</span>}
      </div>
      <div className="ml-[0.3125rem] border-l border-chat-divider pl-3">
        {steps.map((step) => (
          <BrowserStep key={step.toolCallId} step={step} />
        ))}
      </div>
    </div>
  );
}
