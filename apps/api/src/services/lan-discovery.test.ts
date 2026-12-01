import { describe, expect, it } from "vitest";
import { LanDiscovery, lanAnnouncement, type MdnsPublisher } from "./lan-discovery.js";

const config = (lanDiscovery: { enabled: boolean; url?: string }) =>
  ({
    station: { name: "NWFM Test", domain: "nwfm.example.org" },
    users: { appTokens: { lanDiscovery } },
  }) as unknown as Parameters<typeof lanAnnouncement>[0];

function fakePublisher() {
  const published: unknown[] = [];
  const calls: string[] = [];
  const errorListeners: ((e: Error) => void)[] = [];
  const publisher: MdnsPublisher = {
    publish: (service) => {
      published.push(service);
      return { on: (_event, listener) => errorListeners.push(listener) };
    },
    unpublishAll: (cb) => {
      calls.push("unpublishAll");
      cb?.();
    },
    destroy: (cb) => {
      calls.push("destroy");
      cb?.();
    },
  };
  return { publisher, published, calls, errorListeners };
}

describe("LAN discovery (app S15)", () => {
  it("is off unless enabled, and defaults to the station domain over HTTPS", () => {
    expect(lanAnnouncement(config({ enabled: false }))).toBeNull();
    expect(lanAnnouncement(config({ enabled: true }))).toEqual({
      name: "NWFM Test",
      url: "https://nwfm.example.org",
      port: 443,
    });
    expect(lanAnnouncement(config({ enabled: true, url: "https://radio.lan:8443/" }))).toEqual({
      name: "NWFM Test",
      url: "https://radio.lan:8443",
      port: 8443,
    });
  });

  it("publishes _norweradio._tcp with the HTTPS address in TXT, once, and withdraws it", async () => {
    const fake = fakePublisher();
    const logs: string[] = [];
    const lan = new LanDiscovery(
      lanAnnouncement(config({ enabled: true })),
      (m) => logs.push(m),
      () => fake.publisher,
    );
    lan.start();
    lan.start();
    expect(fake.published).toEqual([
      {
        name: "NWFM Test",
        type: "norweradio",
        protocol: "tcp",
        port: 443,
        txt: { server: "https://nwfm.example.org" },
      },
    ]);
    fake.errorListeners[0]!(new Error("name conflict"));
    expect(logs.some((l) => l.includes("name conflict"))).toBe(true);
    await lan.stop();
    expect(fake.calls).toEqual(["unpublishAll", "destroy"]);
    await lan.stop();
    expect(fake.calls).toHaveLength(2);
  });

  it("does nothing when disabled and survives a publisher that fails to start", async () => {
    let created = 0;
    const off = new LanDiscovery(
      null,
      () => {},
      () => {
        created += 1;
        return fakePublisher().publisher;
      },
    );
    off.start();
    expect(created).toBe(0);

    const logs: string[] = [];
    const broken = new LanDiscovery(
      lanAnnouncement(config({ enabled: true })),
      (m) => logs.push(m),
      () => {
        throw new Error("EADDRINUSE");
      },
    );
    expect(() => broken.start()).not.toThrow();
    expect(logs.at(-1)).toContain("EADDRINUSE");
    await expect(broken.stop()).resolves.toBeUndefined();
  });
});
