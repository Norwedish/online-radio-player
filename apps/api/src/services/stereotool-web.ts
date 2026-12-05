/**
 * Stereo Tool's built-in web interface: whether it is on and on which port, read from the
 * preset (.sts). The settings live in the INI section
 *   [Stereo Tool Configuration]
 *   Enable web interface=1
 *   Port=10000
 *   Whitelist=192.168.0.*
 */
import { readFile } from "node:fs/promises";

export interface StereoToolWebUi {
  enabled: boolean;
  port: number | null;
  whitelist: string | null;
}

const SECTION = "stereo tool configuration";

export function parseStereoToolWebUi(sts: string): StereoToolWebUi | null {
  let inSection = false;
  let found = false;
  const out: StereoToolWebUi = { enabled: false, port: null, whitelist: null };
  for (const raw of sts.split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      inSection = header[1]!.trim().toLowerCase() === SECTION;
      continue;
    }
    if (!inSection) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = line.slice(eq + 1).trim();
    if (key === "enable web interface") {
      found = true;
      out.enabled = value === "1";
    } else if (key === "port") {
      found = true;
      const port = Number.parseInt(value, 10);
      out.port = port > 0 && port < 65536 ? port : null;
    } else if (key === "whitelist") {
      out.whitelist = value || null;
    }
  }
  return found ? out : null;
}

/**
 * Whether Stereo Tool's whitelist lets 127.0.0.1 in (the console proxy connects from there).
 * Entries: "127.0.0.1", "127.*.*.*", "127.0.0.0/8", "127/8", comma separated. Null when the
 * whitelist is empty (Stereo Tool's behaviour is then unknown).
 */
export function whitelistAllowsLoopback(whitelist: string | null): boolean | null {
  const entries = (whitelist ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
  if (!entries.length) return null;
  const ip = [127, 0, 0, 1];
  return entries.some((entry) => {
    if (entry.includes("/")) {
      const [base, bitsText] = entry.split("/");
      const bits = Number(bitsText);
      const octets = base!.split(".").map(Number);
      if (!Number.isInteger(bits) || bits < 0 || bits > 32 || octets.some((o) => !(o >= 0)))
        return false;
      const asInt = (o: number[]) => [0, 1, 2, 3].reduce((n, i) => n * 256 + (o[i] ?? 0), 0);
      // Compare the first `bits` bits (division instead of >>> keeps it unsigned and allows /0).
      const block = 2 ** (32 - bits);
      return Math.floor(asInt(octets) / block) === Math.floor(asInt(ip) / block);
    }
    const parts = entry.split(".");
    if (parts.length === 1 && parts[0] === "*") return true;
    return parts.length === 4 && parts.every((p, i) => p === "*" || Number(p) === ip[i]);
  });
}

/** Null when the preset is missing, unreadable or has no web interface settings. */
export async function readStereoToolWebUi(presetPath: string): Promise<StereoToolWebUi | null> {
  try {
    return parseStereoToolWebUi(await readFile(presetPath, "utf8"));
  } catch {
    return null;
  }
}
