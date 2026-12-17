/**
 * 设置 › 外部任务来源的数据：目录条目、各工具登录状态、已登记 CLI（工具开关）、各来源同步状态。
 *
 * 刷新时机照契约 §3.1 H1：`issue_sync_changed`、`cli_auth_changed`、`cli_catalog_changed` 都整页重读；
 * `cli_auth_changed` 自带一条工具的最新状态，先就地换上。终端登录窗口关掉后宿主重查一次，
 * 仍是未登录就标「登录失败」（前端本地标记，下次登录前清掉）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CliAuthStatus,
  CliCatalogView,
  CliToolEntry,
  ExtSourceStatus,
} from "../../../../generated/commands";
import { cliApi } from "../../../abilities/cli/cliApi";
import { cliCatalogApi } from "../../../abilities/cli/catalog/catalogApi";
import { issueExtApi } from "../../../../platform/issueExt";
import { EVENT } from "../../../../platform/events";
import { listenHostEvent } from "../../../../platform/listen";
import { logger } from "../../../../platform/log";
import type { LocalToolFlags } from "./extSourcesModel";

export interface ExtSourcesData {
  catalog: CliCatalogView[];
  auth: Record<string, CliAuthStatus>;
  tools: CliToolEntry[];
  sources: ExtSourceStatus[];
}

const EMPTY: ExtSourcesData = { catalog: [], auth: {}, tools: [], sources: [] };

async function settle<T>(task: Promise<T>, fallback: T, what: string): Promise<T> {
  try {
    return await task;
  } catch (error: unknown) {
    logger.warn(`[ext-sources] ${what} failed`, error);
    return fallback;
  }
}

async function loadAll(): Promise<ExtSourcesData> {
  const [catalog, tools, sources] = await Promise.all([
    settle(cliCatalogApi.list(), [] as CliCatalogView[], "catalog list"),
    settle(cliApi.list(), [] as CliToolEntry[], "cli list"),
    settle(issueExtApi.sourcesStatus(), [] as ExtSourceStatus[], "sources status"),
  ]);
  const statuses = await Promise.all(
    catalog.map((view) => settle(cliCatalogApi.status(view.id), null, `status ${view.id}`)),
  );
  const auth: Record<string, CliAuthStatus> = {};
  for (const status of statuses) if (status) auth[status.catalogId] = status;
  return { catalog, auth, tools, sources };
}

export function useExtSources() {
  const [data, setData] = useState<ExtSourcesData>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [flags, setFlags] = useState<Record<string, LocalToolFlags>>({});
  const terminalLogins = useRef(new Set<string>());

  const reload = useCallback(async () => {
    const next = await loadAll();
    setData(next);
    setLoaded(true);
  }, []);

  const setFlag = useCallback((catalogId: string, patch: LocalToolFlags) => {
    setFlags((prev) => ({ ...prev, [catalogId]: { ...prev[catalogId], ...patch } }));
  }, []);

  useEffect(() => {
    void reload();
    const onAuth = (status: CliAuthStatus) => {
      setData((prev) => ({ ...prev, auth: { ...prev.auth, [status.catalogId]: status } }));
      if (terminalLogins.current.has(status.catalogId) && status.state !== "logging_in") {
        terminalLogins.current.delete(status.catalogId);
        setFlag(status.catalogId, { loginFailed: status.state === "logged_out" });
      }
      void reload();
    };
    const pending = [
      listenHostEvent(EVENT.HOST.ISSUE_SYNC_CHANGED, () => void reload()),
      listenHostEvent(EVENT.HOST.CLI_CATALOG_CHANGED, () => void reload()),
      listenHostEvent(EVENT.HOST.CLI_AUTH_CHANGED, (event) => onAuth(event.payload)),
    ];
    return () => {
      for (const unlisten of pending) void unlisten.then((fn) => fn());
    };
  }, [reload, setFlag]);

  const recheck = useCallback(async (catalogId: string) => {
    const status = await settle(cliCatalogApi.status(catalogId), null, `status ${catalogId}`);
    if (status) setData((prev) => ({ ...prev, auth: { ...prev.auth, [catalogId]: status } }));
  }, []);

  const setToolEnabled = useCallback(async (name: string, enabled: boolean) => {
    const tools = await cliApi.setEnabled(name, enabled);
    setData((prev) => ({ ...prev, tools }));
  }, []);

  const setSourceEnabled = useCallback(async (source: string, enabled: boolean) => {
    const row = await issueExtApi.setSourceEnabled(source, enabled);
    setData((prev) => ({
      ...prev,
      sources: prev.sources.map((item) => (item.source === row.source ? row : item)),
    }));
  }, []);

  const refreshSource = useCallback(async (source: string) => {
    await issueExtApi.refreshSource(source);
  }, []);

  /** 终端类登录开始：等 `cli_auth_changed` 回来判成败。 */
  const markTerminalLogin = useCallback(
    (catalogId: string) => {
      terminalLogins.current.add(catalogId);
      setFlag(catalogId, { loginFailed: false });
    },
    [setFlag],
  );

  return {
    data,
    loaded,
    flags,
    setFlag,
    reload,
    recheck,
    setToolEnabled,
    setSourceEnabled,
    refreshSource,
    markTerminalLogin,
  };
}

export type ExtSourcesController = ReturnType<typeof useExtSources>;
