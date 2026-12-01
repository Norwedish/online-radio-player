/**
 * Local-network announcement for the admin app's "Find on LAN" (app server change S15).
 *
 * Publishes `_norweradio._tcp` over mDNS/DNS-SD with a TXT record `server=https://…`. The app
 * only ever connects to that HTTPS address (never the LAN IP), so certificates stay valid.
 * mDNS is link-local multicast: routers don't forward it, so nothing is announced beyond the LAN.
 * Off by default (`users.appTokens.lanDiscovery.enabled`).
 */
import Bonjour from "bonjour-service";
import type { RuntimeConfig } from "@radio/shared";

export interface LanAnnouncement {
  /** Shown in the app's list: the station name. */
  name: string;
  /** The HTTPS address the app connects to, without a trailing slash. */
  url: string;
  port: number;
}

/** DNS-SD service type, as `_norweradio._tcp`. */
export const LAN_SERVICE_TYPE = "norweradio";

/** What to announce, or null when the announcement is switched off. */
export function lanAnnouncement(
  config: Pick<RuntimeConfig, "station" | "users">,
): LanAnnouncement | null {
  const discovery = config.users.appTokens.lanDiscovery;
  if (!discovery.enabled) return null;
  const url = (discovery.url ?? `https://${config.station.domain}`).replace(/\/+$/, "");
  const parsed = new URL(url);
  return { name: config.station.name, url, port: parsed.port ? Number(parsed.port) : 443 };
}

/** The parts of bonjour-service this uses, so tests can pass a fake. */
export interface MdnsPublisher {
  publish(service: {
    name: string;
    type: string;
    protocol: "tcp";
    port: number;
    txt: Record<string, string>;
  }): { on(event: "error", listener: (error: Error) => void): unknown };
  unpublishAll(callback?: () => void): void;
  destroy(callback?: () => void): void;
}

export class LanDiscovery {
  private mdns: MdnsPublisher | null = null;

  constructor(
    private readonly announcement: LanAnnouncement | null,
    private readonly log: (message: string) => void,
    private readonly createPublisher: () => MdnsPublisher = () => new Bonjour(),
  ) {}

  /** Starts announcing; a failure is logged and never stops the API. */
  start(): void {
    const a = this.announcement;
    if (!a || this.mdns) return;
    try {
      this.mdns = this.createPublisher();
      const service = this.mdns.publish({
        name: a.name,
        type: LAN_SERVICE_TYPE,
        protocol: "tcp",
        port: a.port,
        txt: { server: a.url },
      });
      service.on("error", (error) => this.log(`LAN discovery error: ${error.message}`));
      this.log(`LAN discovery: announcing "${a.name}" (${a.url}) as _${LAN_SERVICE_TYPE}._tcp`);
    } catch (error) {
      this.mdns = null;
      this.log(`LAN discovery could not start: ${error instanceof Error ? error.message : error}`);
    }
  }

  /** Withdraws the announcement (goodbye packets) and closes the socket. */
  stop(): Promise<void> {
    const mdns = this.mdns;
    this.mdns = null;
    if (!mdns) return Promise.resolve();
    return new Promise((resolve) => mdns.unpublishAll(() => mdns.destroy(() => resolve())));
  }
}
