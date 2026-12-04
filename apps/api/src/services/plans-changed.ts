/**
 * `plans:changed` payloads (admin app S4). Clients refresh only the date they show: each message
 * names one station-local date and the hours on it that changed. `everyDay` marks an every-day
 * override or slot change, which affects that hour on every date.
 */
export interface PlansChanged {
  date: string;
  hours: number[];
  everyDay?: boolean;
}

/** Groups generator changes by date, hours sorted and unique. */
export function plansChangedPayloads(changes: { date: string; hour: number }[]): PlansChanged[] {
  const byDate = new Map<string, Set<number>>();
  for (const { date, hour } of changes) {
    const hours = byDate.get(date) ?? new Set<number>();
    hours.add(hour);
    byDate.set(date, hours);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, hours]) => ({ date, hours: [...hours].sort((a, b) => a - b) }));
}
