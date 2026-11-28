/** Segmented VU meters and the studio clock (the console's signature element). */
import { useEffect, useRef, useState } from "react";
import type { StereoLevels } from "../lib/types";
import { cx } from "./ui";

/** 1 dB per segment from −60 to 0 dBFS. */
const MIN_DB = -60;
const SEGMENTS = 60;
/** Scale marks for vertical meters. */
const SCALE = [0, -3, -6, -12, -20, -30, -40, -60];
/** Peak hold: the highest peak stays this long, then falls at FALL_DB_PER_S. */
const HOLD_MS = 1500;
const FALL_DB_PER_S = 20;

function colorAt(db: number): string {
  if (db > -3) return "bg-clip";
  if (db > -12) return "bg-tally";
  return "bg-signal";
}

/** Segments lit for a level (0…n). */
const litFor = (db: number, n = SEGMENTS) =>
  Math.round(((Math.max(MIN_DB, Math.min(0, db)) - MIN_DB) / -MIN_DB) * n);

const dbText = (db: number) => (db <= -100 ? "–∞" : db.toFixed(1));

/** Holds the highest peak for HOLD_MS, then lets it fall (re-evaluated on every new value). */
function usePeakHold(peak: number): number {
  const held = useRef({ value: -120, at: 0 });
  const now = performance.now();
  const h = held.current;
  if (peak >= h.value) held.current = { value: peak, at: now };
  else if (now - h.at > HOLD_MS) {
    const fallen = h.value - ((now - h.at - HOLD_MS) / 1000) * FALL_DB_PER_S;
    if (fallen <= peak) held.current = { value: peak, at: now };
    else return fallen;
  }
  return held.current.value;
}

/** One strip: RMS lit, the instantaneous peak and the held peak as single segments. */
function Strip({ peak, rms, vertical }: { peak: number; rms: number; vertical: boolean }) {
  const held = usePeakHold(peak);
  const lit = litFor(rms);
  const peakSeg = litFor(peak) - 1;
  const holdSeg = litFor(held) - 1;
  return (
    <div className={cx("flex gap-px", vertical ? "h-full w-2 flex-col-reverse" : "min-h-0 flex-1")}>
      {Array.from({ length: SEGMENTS }, (_, i) => {
        const db = MIN_DB + ((i + 1) / SEGMENTS) * -MIN_DB;
        const on = i < lit || i === peakSeg || i === holdSeg;
        return (
          <span
            key={i}
            className={cx(
              vertical ? "w-full flex-1" : "h-full flex-1",
              "rounded-[1px]",
              on ? colorAt(db) : "bg-line",
              on && i >= lit ? "opacity-80" : "",
            )}
          />
        );
      })}
    </div>
  );
}

/** dB marks beside a vertical meter, positioned on the same −60…0 scale. */
function Scale({ side }: { side: "left" | "right" }) {
  return (
    <div
      className="relative h-full w-5 font-display text-[9px] leading-none text-faint"
      aria-hidden
    >
      {SCALE.map((db) => (
        <span
          key={db}
          className={cx("absolute -translate-y-1/2", side === "left" ? "right-0" : "left-0")}
          style={{ top: `${((0 - db) / -MIN_DB) * 100}%` }}
        >
          {db}
        </span>
      ))}
    </div>
  );
}

/**
 * Level meter, 1 dB per segment with peak hold. With `ch` (left/right) it shows two strips:
 * L above R, or L left of R when vertical. Without it a single strip from `peak`/`rms`.
 * The number is the louder RMS. Vertical meters fill their parent's height (give it one)
 * and show a dB scale on `scaleSide`.
 */
export function VuBar({
  peak,
  rms,
  ch,
  label,
  vertical = false,
  scaleSide = "left",
  className,
}: {
  peak: number;
  rms: number;
  /** Left and right levels; falls back to a single strip when absent (older worker). */
  ch?: StereoLevels;
  label?: string;
  vertical?: boolean;
  scaleSide?: "left" | "right";
  className?: string;
}) {
  const shown = ch ? Math.max(ch[0].rms, ch[1].rms) : rms;
  const meter = {
    role: "meter",
    "aria-label": label ?? "level",
    "aria-valuemin": MIN_DB,
    "aria-valuemax": 0,
    "aria-valuenow": Math.round(Math.max(MIN_DB, shown)),
    "aria-valuetext": ch
      ? `left ${dbText(ch[0].rms)} dB, right ${dbText(ch[1].rms)} dB`
      : `${dbText(rms)} dB`,
  } as const;
  const strips = ch ? (
    <>
      <Strip peak={ch[0].peak} rms={ch[0].rms} vertical={vertical} />
      <Strip peak={ch[1].peak} rms={ch[1].rms} vertical={vertical} />
    </>
  ) : (
    <Strip peak={peak} rms={rms} vertical={vertical} />
  );

  if (vertical) {
    return (
      <div {...meter} className={cx("flex h-full flex-col items-center gap-1.5", className)}>
        <div className="flex min-h-0 flex-1 gap-1">
          {scaleSide === "left" ? <Scale side="left" /> : null}
          <div className="flex h-full gap-[3px]">{strips}</div>
          {scaleSide === "right" ? <Scale side="right" /> : null}
        </div>
        {ch ? (
          <div
            className="flex gap-[3px] font-display text-[9px] leading-none text-faint"
            aria-hidden
          >
            <span className="w-2 text-center">L</span>
            <span className="w-2 text-center">R</span>
          </div>
        ) : null}
        <span className="font-display text-sm tnum text-muted">{dbText(shown)}</span>
        {label ? <span className="text-xs text-muted">{label}</span> : null}
      </div>
    );
  }

  return (
    <div {...meter} className={cx("flex items-center gap-2", className)}>
      {label ? <span className="w-20 shrink-0 text-xs text-muted">{label}</span> : null}
      {ch ? (
        <div className="flex h-3.5 flex-1 items-stretch gap-1.5">
          <span
            className="flex flex-col justify-between font-display text-[9px] leading-[6px] text-faint"
            aria-hidden
          >
            <span>L</span>
            <span>R</span>
          </span>
          <div className="flex flex-1 flex-col gap-[2px]">{strips}</div>
        </div>
      ) : (
        <div className="flex h-3 flex-1">{strips}</div>
      )}
      <span className="w-14 shrink-0 text-right font-display text-sm tnum text-muted">
        {dbText(shown)}
      </span>
    </div>
  );
}

/** Small stereo meter for compact places (header player, listener page): L above R, no text. */
export function MiniVu({
  ch,
  label = "Level",
  className,
}: {
  ch: StereoLevels;
  label?: string;
  className?: string;
}) {
  // 2.5 dB per segment: as fine as fits in a header.
  const n = 24;
  const row = (db: number, peak: number) => {
    const lit = litFor(db, n);
    const pk = litFor(peak, n) - 1;
    return (
      <div className="flex flex-1 gap-px">
        {Array.from({ length: n }, (_, i) => (
          <span
            key={i}
            className={cx(
              "h-full flex-1 rounded-[1px]",
              i < lit || i === pk ? colorAt(MIN_DB + ((i + 1) / n) * -MIN_DB) : "bg-line",
            )}
          />
        ))}
      </div>
    );
  };
  return (
    <div
      className={cx("flex h-3 w-20 flex-col gap-px", className)}
      role="meter"
      aria-label={label}
      aria-valuemin={MIN_DB}
      aria-valuemax={0}
      aria-valuenow={Math.round(Math.max(MIN_DB, ch[0].rms, ch[1].rms))}
      aria-valuetext={`left ${dbText(ch[0].rms)} dB, right ${dbText(ch[1].rms)} dB`}
    >
      {row(ch[0].rms, ch[0].peak)}
      {row(ch[1].rms, ch[1].peak)}
    </div>
  );
}

/** Counts down to the next locked news boundary; amber tally when on air. */
export function StudioClock({
  timeZone,
  nextBoundaryMs,
  onAir,
  live,
}: {
  timeZone: string;
  nextBoundaryMs: number | null;
  onAir: boolean;
  live: boolean;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  const parts = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  const toNews = nextBoundaryMs ? Math.max(0, Math.round((nextBoundaryMs - now) / 1000)) : null;
  const seconds = Number(get("second"));
  return (
    <div className="flex items-center gap-4">
      <span
        className={cx(
          "inline-flex h-7 items-center gap-2 rounded px-2.5 font-display text-sm font-semibold tracking-wider",
          live
            ? "bg-clip text-white tally-live"
            : onAir
              ? "bg-tally text-desk"
              : "border border-line-strong text-faint",
        )}
      >
        <span className={cx("size-2 rounded-full", live || onAir ? "bg-current" : "bg-faint")} />
        {live ? "Live mic" : onAir ? "On air" : "Off air"}
      </span>
      <div className="flex items-baseline gap-1 font-display tnum" aria-label="Station time">
        <span className="text-3xl font-semibold leading-none">
          {get("hour")}:{get("minute")}
        </span>
        <span className="w-7 text-xl leading-none text-tally">
          {String(seconds).padStart(2, "0")}
        </span>
      </div>
      {toNews !== null ? (
        <div className="hidden flex-col leading-tight sm:flex">
          <span className="text-xs text-muted">News in</span>
          <span
            className={cx(
              "font-display text-lg font-semibold tnum leading-none",
              toNews <= 60 ? "text-tally" : "text-legend",
            )}
          >
            {Math.floor(toNews / 60)}:{String(toNews % 60).padStart(2, "0")}
          </span>
        </div>
      ) : null}
    </div>
  );
}
