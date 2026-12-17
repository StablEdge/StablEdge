import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CliToolEntry } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import { cliApi, cliErrorText } from "./cliApi";
import { useCliCatalogListener } from "./useCliCatalogListener";

export interface CliToolsState {
  tools: CliToolEntry[];
  loaded: boolean;
  /** 读列表失败的文案。 */
  error: string | null;
  reload: () => Promise<void>;
  /** 写命令返回的全量列表直接换上，不必再读一次。 */
  replace: (next: CliToolEntry[]) => void;
}

/** CLI 登记表：挂载时读一次，之后跟随 `cli_catalog_changed` 重读。 */
export function useCliTools(): CliToolsState {
  const { t } = useTranslation("skills");
  const [tools, setTools] = useState<CliToolEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  const reload = useCallback(async () => {
    try {
      const list = await cliApi.list();
      if (!alive.current) return;
      setTools(list);
      setError(null);
    } catch (e) {
      logger.error("[cli] list failed:", e);
      if (alive.current) setError(cliErrorText(e, t));
    } finally {
      if (alive.current) setLoaded(true);
    }
  }, [t]);

  useEffect(() => {
    alive.current = true;
    void reload();
    return () => {
      alive.current = false;
    };
  }, [reload]);

  const onCatalogChanged = useCallback(() => void reload(), [reload]);
  useCliCatalogListener(onCatalogChanged);

  const replace = useCallback((next: CliToolEntry[]) => {
    if (alive.current) setTools(next);
  }, []);

  return { tools, loaded, error, reload, replace };
}
