import { useCallback, useEffect, useRef, useState } from "react";
import type { HarnessInfo } from "../../../api.js";
import type { ProfileRecord } from "@noodlecup/domain";
import type { McpPresetRecord, McpServerRecordExtended } from "../../../lib/connectionsTypes.js";
import type { HarnessGuideSnapshot } from "../../../lib/uiGuideHarness.js";
import { api } from "../../../api.js";

export interface HarnessSnapshotState {
  snapshot: HarnessGuideSnapshot;
  loading: boolean;
  /** One honest error note per failed source (ids: harnesses/profiles/servers/presets). */
  errors: Readonly<Record<string, string>>;
  refresh: () => void;
}

/**
 * Single shared loader for the UI Guide Harness Environment sections: fetches
 * live harnesses, profiles, MCP servers, and App Connect presets in parallel.
 * `null` per source means unavailable (graceful degradation — the optional
 * presets endpoint and any hard failure both land there with an honest note).
 */
export function useHarnessSnapshot(): HarnessSnapshotState {
  const [snapshot, setSnapshot] = useState<HarnessGuideSnapshot>({
    harnesses: null,
    profiles: null,
    servers: null,
    presets: null,
    generatedAt: null,
  });
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    const nextErrors: Record<string, string> = {};

    const guard = async <T,>(id: string, run: () => Promise<T>): Promise<T | null> => {
      try {
        return await run();
      } catch (e) {
        nextErrors[id] = e instanceof Error ? e.message : String(e);
        return null;
      }
    };

    const [harnesses, profiles, servers, presets] = await Promise.all([
      guard("harnesses", () => api.harnesses()),
      guard("profiles", () => api.profiles()),
      guard("servers", () => api.listMcpServers()),
      guard("presets", async () => {
        const result = await api.listMcpPresets();
        return result.ok ? result.data : null;
      }),
    ]);

    if (seq !== loadSeq.current) return; // a newer refresh superseded this one
    setSnapshot({
      harnesses,
      profiles,
      servers,
      presets,
      generatedAt: Date.now(),
    });
    setErrors(nextErrors);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return { snapshot, loading, errors, refresh: () => void load() };
}
