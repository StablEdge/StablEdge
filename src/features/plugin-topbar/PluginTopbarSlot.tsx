import { Ellipsis } from "../../shared/ui/icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusedInterval } from "../../shared/hooks/useFocusedInterval";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import { PluginIcon } from "../knowledge-plugins/PluginIcon";
import {
  mapAvailablePluginWorkspaces,
  usePluginWorkspaceStore,
} from "../plugin-workspace/pluginWorkspaceStore";
import { sendThreadKey } from "../plugin-workspace/agentBindings";
import { openPluginEntry } from "../plugin-window/pluginEntryLaunch";
import { listPluginRecords } from "../../platform/pluginWorkspace";
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { listenPluginLifecycleEvent } from "../../platform/listen";
import type { PluginRecord } from "../../generated/commands";
import {
  mapPluginTopbarItems,
  type PluginTopbarItemDefinition,
  type PluginTopbarSide,
  type PluginTopbarSnapshot,
  type PluginTopbarTone,
} from "./pluginTopbarModel";
import { PluginTopbarSurface } from "./PluginTopbarSurface";

const PLUGIN_RECORDS_POLL_MS = 30_000;

const TONE_CLASS: Record<PluginTopbarTone, string> = {
  neutral: "text-fg-muted",
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
};

function useTopbarSnapshot(item: PluginTopbarItemDefinition): PluginTopbarSnapshot {
  const { contribution } = item;
  const [snapshot, setSnapshot] = useState<PluginTopbarSnapshot>({
    text: contribution.label,
    tooltip: contribution.tooltip,
    tone: "neutral",
  });

  const generationRef = useRef(0);
  const refresh = useCallback(() => {
    if (!contribution.worker || !contribution.method) return;
    const generation = generationRef.current;
    void invokeCmd(CMD.PLUGIN_TOPBAR_SNAPSHOT, {
      pluginId: item.pluginId,
      itemId: contribution.id,
    })
      .then((next) => {
        if (generationRef.current === generation) setSnapshot(next);
      })
      .catch(() => {
        // 动态提供者失败时保留最近一次有效值；初始值始终来自已验签清单。
      });
  }, [contribution, item.pluginId]);

  useEffect(() => {
    setSnapshot({
      text: contribution.label,
      tooltip: contribution.tooltip,
      tone: "neutral",
    });
    refresh();
    return () => {
      generationRef.current += 1;
    };
  }, [contribution, refresh]);
  useFocusedInterval(refresh, Math.max(5, contribution.refresh_seconds) * 1_000);

  return snapshot;
}

function TopbarItem({
  item,
  onActivateChat,
  inMenu = false,
}: {
  item: PluginTopbarItemDefinition;
  onActivateChat: () => void;
  inMenu?: boolean;
}) {
  const snapshot = useTopbarSnapshot(item);
  const clickable = Boolean(item.contribution.workspace);
  const toneClass = TONE_CLASS[snapshot.tone ?? "neutral"];
  const title = snapshot.tooltip || item.contribution.tooltip || item.pluginName;

  const activate = useCallback(async () => {
    const workspaceId = item.contribution.workspace;
    if (!workspaceId) return;
    let definition = usePluginWorkspaceStore
      .getState()
      .available.find(
        (candidate) =>
          candidate.pluginId === item.pluginId && candidate.workspace.id === workspaceId,
      );
    if (!definition) {
      const records = await listPluginRecords();
      const available = mapAvailablePluginWorkspaces(records);
      definition = available.find(
        (candidate) =>
          candidate.pluginId === item.pluginId && candidate.workspace.id === workspaceId,
      );
      await usePluginWorkspaceStore.getState().refresh();
    }
    // launch=window → 开窗、不切回对话页；否则切回对话页并打开面板。
    if (definition) {
      await openPluginEntry({
        definition,
        threadKey: sendThreadKey(null),
        beforePanel: onActivateChat,
      });
    } else {
      onActivateChat();
    }
  }, [item, onActivateChat]);

  if (item.contribution.entrypoint) return <PluginTopbarSurface item={item} />;

  const content = (
    <>
      <PluginIcon
        pluginId={item.pluginId}
        hasIcon={item.hasIcon}
        sizePx={14}
        alt={item.pluginName}
      />
      <span className={inMenu ? "min-w-0 flex-1 truncate" : "max-w-28 truncate"}>
        {snapshot.text}
      </span>
    </>
  );
  const className = `${inMenu ? "w-full px-2" : "px-1.5"} flex h-7 items-center gap-1.5 rounded-md text-caption ${toneClass} ${
    clickable ? "transition-colors hover:bg-surface-hover hover:text-fg-secondary" : ""
  }`;

  return clickable ? (
    <button
      data-window-control="true"
      type="button"
      className={className}
      title={title}
      onClick={activate}
    >
      {content}
    </button>
  ) : (
    <span className={className} title={title}>
      {content}
    </span>
  );
}

export function PluginTopbarSlot({
  side,
  maxVisible,
  onActivateChat,
}: {
  side: PluginTopbarSide;
  maxVisible: number;
  onActivateChat: () => void;
}) {
  const [records, setRecords] = useState<PluginRecord[]>([]);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const items = mapPluginTopbarItems(records, side);
  const visible = items.slice(0, maxVisible);
  const overflow = items.slice(maxVisible);

  const refresh = useCallback(() => {
    void listPluginRecords()
      .then(setRecords)
      .catch(() => setRecords([]));
  }, []);

  useEffect(() => {
    refresh();
    const lifecycleOff = listenPluginLifecycleEvent(refresh);
    return () => {
      void lifecycleOff.then((dispose) => dispose());
    };
  }, [refresh]);
  useFocusedInterval(refresh, PLUGIN_RECORDS_POLL_MS);

  if (items.length === 0) return null;
  return (
    <div className="flex min-w-0 items-center">
      {visible.map((item) => (
        <TopbarItem
          key={`${item.pluginId}:${item.contribution.id}`}
          item={item}
          onActivateChat={onActivateChat}
        />
      ))}
      {overflow.length > 0 && (
        <DropdownShell
          open={overflowOpen}
          onOpenChange={setOverflowOpen}
          placement={side === "right" ? "bottom-end" : "bottom-start"}
          offset={4}
          role="menu"
          className="z-[220] min-w-52 rounded-lg border border-border bg-surface-elevated p-1 shadow-lg"
          trigger={({ ref, getReferenceProps }) => (
            <button
              {...getReferenceProps()}
              ref={ref}
              data-window-control="true"
              type="button"
              className="flex h-7 w-7 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg-secondary"
              title={overflow.map((item) => item.pluginName).join(", ")}
              aria-label={overflow.map((item) => item.pluginName).join(", ")}
            >
              <Ellipsis size={15} />
            </button>
          )}
        >
          {overflow.map((item) => (
            <TopbarItem
              key={`${item.pluginId}:${item.contribution.id}`}
              item={item}
              onActivateChat={() => {
                setOverflowOpen(false);
                onActivateChat();
              }}
              inMenu
            />
          ))}
        </DropdownShell>
      )}
    </div>
  );
}

/**
 * 对话工作区专用插件顶栏。`full` 项独占整行；否则最多渲染左、中、右三个分区，
 * 每区只激活优先级最高的一项。启用阶段负责解决同分区插件冲突。
 */
export function PluginWorkspaceTopbar({ onActivateChat }: { onActivateChat: () => void }) {
  const [records, setRecords] = useState<PluginRecord[]>([]);
  const refresh = useCallback(() => {
    void listPluginRecords()
      .then(setRecords)
      .catch(() => setRecords([]));
  }, []);

  useEffect(() => {
    refresh();
    const lifecycleOff = listenPluginLifecycleEvent(refresh);
    return () => {
      void lifecycleOff.then((dispose) => dispose());
    };
  }, [refresh]);
  useFocusedInterval(refresh, PLUGIN_RECORDS_POLL_MS);

  const full = mapPluginTopbarItems(records, "full")[0];
  if (full) {
    return (
      <div className="sd-system-ui flex min-h-9 shrink-0 items-center rounded-lg border border-line bg-surface px-2 text-fg">
        <div className="flex min-w-0 flex-1 items-center">
          <TopbarItem item={full} onActivateChat={onActivateChat} />
        </div>
      </div>
    );
  }

  const regions = (["left", "center", "right"] as const).map(
    (side) => mapPluginTopbarItems(records, side)[0],
  );
  if (regions.every((item) => !item)) return null;

  return (
    <div className="sd-system-ui flex min-h-9 shrink-0 items-center rounded-lg border border-line bg-surface px-2 text-fg">
      <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center">
        <div className="flex min-w-0 justify-start">
          {regions[0] && <TopbarItem item={regions[0]} onActivateChat={onActivateChat} />}
        </div>
        <div className="flex min-w-0 justify-center">
          {regions[1] && <TopbarItem item={regions[1]} onActivateChat={onActivateChat} />}
        </div>
        <div className="flex min-w-0 justify-end">
          {regions[2] && <TopbarItem item={regions[2]} onActivateChat={onActivateChat} />}
        </div>
      </div>
    </div>
  );
}
