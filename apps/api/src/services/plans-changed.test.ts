import { describe, expect, it } from "vitest";
import { plansChangedPayloads } from "./plans-changed.js";

describe("plans:changed payloads (S4)", () => {
  it("groups changes per date with sorted, unique hours", () => {
    expect(
      plansChangedPayloads([
        { date: "2026-12-06", hour: 5 },
        { date: "2026-12-05", hour: 23 },
        { date: "2026-12-06", hour: 1 },
        { date: "2026-12-06", hour: 5 },
      ]),
    ).toEqual([
      { date: "2026-12-05", hours: [23] },
      { date: "2026-12-06", hours: [1, 5] },
    ]);
  });

  it("sends nothing when nothing changed", () => {
    expect(plansChangedPayloads([])).toEqual([]);
  });
});
