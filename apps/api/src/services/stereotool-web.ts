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

/** Null when the preset is missing, unreadable or has no web interface settings. */
export async function readStereoToolWebUi(presetPath: string): Promise<StereoToolWebUi | null> {
  try {
    return parseStereoToolWebUi(await readFile(presetPath, "utf8"));
  } catch {
    return null;
  }
}
