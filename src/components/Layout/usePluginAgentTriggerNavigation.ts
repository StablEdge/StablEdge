import { useEffect } from "react";

export function usePluginAgentTriggerNavigation(onTrigger: () => void): void {
  useEffect(() => {
    window.addEventListener("stabledge:plugin-agent-triggered", onTrigger);
    return () => window.removeEventListener("stabledge:plugin-agent-triggered", onTrigger);
  }, [onTrigger]);
}
