import { useQuery } from "@tanstack/react-query";
import { get } from "../lib/api";
import { useAuth } from "./auth";
import { useLive } from "./live";

export interface StereoToolWebUi {
  enabled: boolean;
  port: number | null;
  whitelist: string | null;
  /** Whether the whitelist lets the console's proxy (127.0.0.1) in; null = no whitelist. */
  loopbackAllowed: boolean | null;
}

/**
 * Stereo Tool's built-in web interface (port from the .sts). `available` when Stereo Tool
 * is enabled, the preset has the web interface on with a port, and the user may manage
 * settings (the interface itself has no login).
 */
export function useStereoToolWebUi() {
  const { can } = useAuth();
  const enabled = useLive((s) => s.state?.stereotool.enabled ?? false);
  const allowed = can("settings:manage");
  const q = useQuery({
    queryKey: ["st"],
    queryFn: () => get<{ webUi?: StereoToolWebUi | null }>("/api/settings/stereotool"),
    enabled: allowed,
    staleTime: 60_000,
  });
  const webUi = q.data?.webUi ?? null;
  return {
    loading: allowed && q.isLoading,
    stereoToolEnabled: enabled,
    webUi,
    available: allowed && enabled && Boolean(webUi?.enabled && webUi.port),
  };
}
