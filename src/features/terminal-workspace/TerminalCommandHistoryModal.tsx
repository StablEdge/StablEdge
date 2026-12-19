import { requireAccountScopeToken } from "../../platform/accountScope";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CornerDownLeft, History, Search, Trash2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { TerminalCommandHistoryRow } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { modShortcut } from "../../i18n/modKey";
import { invokeCmd } from "../../platform/invoke";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import {
  KEY_ARROW_DOWN,
  KEY_ARROW_UP,
  KEY_ENTER,
  TERMINAL_COMMAND_SUBMIT,
  TERMINAL_FOCUS_EVENT,
  TERMINAL_HISTORY_CHANGED_EVENT,
  TERMINAL_HISTORY_LIST_LIMIT,
  TERMINAL_HISTORY_SHORTCUT_SUFFIX,
} from "./constants";
import { formatShortcutCombo } from "../../i18n/modKey";
import { isMacOS } from "../../platform/os";

/** Windows 保持原文案；macOS 显示 ⌥⇧⌘H（判断逻辑本就接受 ⌘）。 */
function historyShortcutLabel(): string {
  return isMacOS()
    ? formatShortcutCombo({ key: "H", mod: true, alt: true, shift: true })
    : modShortcut(TERMINAL_HISTORY_SHORTCUT_SUFFIX);
}

export function TerminalCommandHistoryModal({
  open,
  shellId,
  onClose,
}: {
  open: boolean;
  shellId: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation("editor");
  const [entries, setEntries] = useState<TerminalCommandHistoryRow[]>([]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [confirmClear, setConfirmClear] = useState(false);

  const load = useCallback(async () => {
    const rows = await invokeCmd(CMD.TERMINAL_HISTORY_LIST, {
      shellId: null,
      query: null,
      limit: TERMINAL_HISTORY_LIST_LIMIT,
    });
    setEntries(rows);
  }, []);

  useEffect(() => {
    if (!open) return;
    void load();
    const refresh = () => void load();
    window.addEventListener(TERMINAL_HISTORY_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(TERMINAL_HISTORY_CHANGED_EVENT, refresh);
  }, [load, open]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setSelected(0);
      setConfirmClear(false);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return entries.filter((entry) => !needle || entry.command.toLowerCase().includes(needle));
  }, [entries, query]);

  useEffect(() => {
    setSelected(0);
  }, [query]);

  const send = async (entry: TerminalCommandHistoryRow, execute: boolean) => {
    const targetShellId = shellId ?? entry.shell_id;
    await invokeCmd(CMD.TERMINAL_WRITE, {
      shellId: targetShellId,
      input: `${entry.command}${execute ? TERMINAL_COMMAND_SUBMIT : ""}`,
    });
    onClose();
    window.dispatchEvent(new CustomEvent(TERMINAL_FOCUS_EVENT, { detail: targetShellId }));
  };

  if (!open) return null;

  return (
    <AppModal
      variant="workspace"
      widthClassName="w-[720px]"
      heightClassName="h-[70vh] max-h-[760px]"
      onClose={onClose}
    >
      <AppModalHeader
        icon={<History size={18} />}
        closeLabel={t("file.closeTab")}
        title={
          <div className="flex items-center justify-between gap-3">
            <span>{t("terminal.history.title")}</span>
            <span className="rounded-md border border-line px-1.5 py-0.5 text-caption text-fg-muted">
              {historyShortcutLabel()}
            </span>
          </div>
        }
      >
        <div className="relative mt-3">
          <Search
            size={14}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-muted"
          />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === KEY_ARROW_DOWN) {
                event.preventDefault();
                setSelected((value) => Math.min(value + 1, filtered.length - 1));
              } else if (event.key === KEY_ARROW_UP) {
                event.preventDefault();
                setSelected((value) => Math.max(value - 1, 0));
              } else if (event.key === KEY_ENTER && filtered[selected]) {
                event.preventDefault();
                void send(filtered[selected], !event.shiftKey);
              }
            }}
            placeholder={t("terminal.history.placeholder")}
            className="w-full rounded-lg border border-line bg-surface py-2 pl-8 pr-3 text-body text-fg outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
          />
        </div>
      </AppModalHeader>
      <AppModalBody className="space-y-1" padded={false}>
        {filtered.length === 0 ? (
          <div className="flex h-full items-center justify-center text-body text-fg-muted">
            {t("terminal.history.empty")}
          </div>
        ) : (
          filtered.map((entry, index) => (
            <div
              key={entry.id}
              className={`group flex w-full items-center text-left ${
                index === selected ? "bg-surface-active" : "hover:bg-surface-hover"
              }`}
            >
              <button
                type="button"
                onClick={() => void send(entry, true)}
                className="flex min-w-0 flex-1 items-center gap-3 px-5 py-2.5"
              >
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    entry.exit_code === 0 ? "bg-success" : "bg-danger"
                  }`}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-body text-fg">
                    {entry.command}
                  </span>
                  <span className="block truncate text-caption text-fg-muted">
                    {entry.cwd} · {new Date(entry.created_at_ms).toLocaleString()}
                  </span>
                </span>
              </button>
              <button
                type="button"
                title={t("terminal.history.insert")}
                aria-label={t("terminal.history.insert")}
                onClick={(event) => {
                  event.stopPropagation();
                  void send(entry, false);
                }}
                className="mr-4 rounded-md p-1.5 text-fg-muted opacity-0 hover:bg-surface-hover hover:text-fg group-hover:opacity-100 focus:opacity-100"
              >
                <CornerDownLeft size={14} />
              </button>
            </div>
          ))
        )}
      </AppModalBody>
      <AppModalFooter align="between">
        <span className="text-caption text-fg-muted">
          {t("terminal.history.count", { count: filtered.length })}
        </span>
        <button
          type="button"
          onClick={() => {
            if (!confirmClear) {
              setConfirmClear(true);
              return;
            }
            void invokeCmd(CMD.TERMINAL_HISTORY_CLEAR, {
              shellId: null,
              scopeToken: requireAccountScopeToken(),
            }).then(() => {
              setEntries([]);
              setConfirmClear(false);
            });
          }}
          className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-body text-danger hover:bg-danger/10"
        >
          <Trash2 size={14} />
          {confirmClear ? t("terminal.history.clearConfirm") : t("terminal.history.clear")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
