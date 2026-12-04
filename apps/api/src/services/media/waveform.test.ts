import { describe, expect, it } from "vitest";
import { peaksFromPcm } from "./waveform.js";

describe("waveform peaks (S9)", () => {
  it("reduces PCM to int8 min/max pairs per bucket", () => {
    const pcm = Int16Array.from([0, 16_384, -16_384, 0, 32_767, -32_768, 100, -100]);
    expect(peaksFromPcm(pcm, 2)).toEqual([-64, 64, -127, 127]);
  });

  it("gives zero pairs for silence and empty input", () => {
    expect(peaksFromPcm(new Int16Array(10), 3)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(peaksFromPcm(new Int16Array(0), 2)).toEqual([0, 0, 0, 0]);
  });

  it("covers every sample when there are fewer samples than points", () => {
    const peaks = peaksFromPcm(Int16Array.from([32_767]), 4);
    expect(peaks).toHaveLength(8);
    expect(peaks[1]).toBe(127);
  });
});
