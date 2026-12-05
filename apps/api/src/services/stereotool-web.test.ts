import { describe, expect, it } from "vitest";
import { parseStereoToolWebUi } from "./stereotool-web.js";

describe("Stereo Tool web interface from the .sts", () => {
  it("reads enable, port and whitelist from [Stereo Tool Configuration]", () => {
    const sts = [
      "[FM Transmitter]",
      "UECP Port=4001",
      "[Stereo Tool Configuration]",
      "Enable web interface=1",
      "Port=10000",
      "Whitelist=192.168.0.*",
      "[True Bass]",
      "Port=1",
    ].join("\r\n");
    expect(parseStereoToolWebUi(sts)).toEqual({
      enabled: true,
      port: 10000,
      whitelist: "192.168.0.*",
    });
  });

  it("reports a disabled interface", () => {
    expect(
      parseStereoToolWebUi("[Stereo Tool Configuration]\nEnable web interface=0\nPort=8080\n"),
    ).toEqual({ enabled: false, port: 8080, whitelist: null });
  });

  it("returns null when the preset has no web interface settings", () => {
    expect(parseStereoToolWebUi("[Stereo Tool]\n")).toBeNull();
  });

  it("ignores an invalid port", () => {
    expect(
      parseStereoToolWebUi("[Stereo Tool Configuration]\nEnable web interface=1\nPort=abc\n")?.port,
    ).toBeNull();
  });
});
