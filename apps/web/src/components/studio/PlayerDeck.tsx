/**
 * One on-air studio player (A/B): transport, timers (elapsed, remaining,
 * intro, outro, cue), seekable progress bar with markers, fader and meter.
 * Positions come from the 10 Hz meter frames, so the timers run smoothly.
 */
import { useState, type KeyboardEvent, type MouseEvent } from "react";
import {
  ArrowDownToLine,
  Eject,
  FolderOpen,
  Headphones,
  Lock,
  Pause,
  Play,
  Repeat,
  SkipForward,
  Square,
  TrendingDown,
} from "lucide-react";
import { useLive } from "../../hooks/live";
import { trackLine } from "../../lib/format";
import type { AutoDeck, StudioPlayer } from "../../lib/types";
import { command } from "../console";
import { VuBar } from "../meters";
import { Badge, Button, cx } from "../ui";
import { droppedMedia, isMediaDrag } from "./drag";

/** m:ss.t for the big studio timers. */
export function tenths(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "–:––.–";
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return `${m}:${rest.toFixed(1).padStart(4, "0")}`;
}

const STATUS: Record<
  StudioPlayer["status"],
  { label: string; tone: "bad" | "warn" | "good" | "neutral" }
> = {
  playing: { label: "On air", tone: "bad" },
  paused: { label: "Paused", tone: "warn" },
  loaded: { label: "Cued", tone: "good" },
  empty: { label: "Empty", tone: "neutral" },
};

/** Status label while the deck shows the Auto DJ. */
function autoStatus(
  player: StudioPlayer,
  note: AutoDeck["note"],
): { label: string; tone: "bad" | "warn" | "good" | "neutral" } {
  if (note === "emergency") return { label: "Emergency", tone: "neutral" };
  if (player.status === "paused")
    return { label: note === "live" ? "Paused (live)" : "Paused", tone: "warn" };
  if (player.status === "playing") return { label: "On air", tone: "bad" };
  if (player.status === "loaded") return { label: "Next", tone: "good" };
  return { label: "Empty", tone: "neutral" };
}

export function PlayerDeck({
  player,
  controls,
  auto = null,
  onLoad,
  onPreview,
  side = player.id === "A" ? "right" : "left",
}: {
  player: StudioPlayer;
  controls: boolean;
  /**
   * The deck shows what the Auto DJ plays under this letter ("Auto DJ in the decks"):
   * transport and loading are locked, a thin bar shows the Auto DJ level.
   */
  auto?: { note: AutoDeck["note"]; level: number } | null;
  /** Where the vertical meter and fader sit: facing the other player (A right, B left). */
  side?: "left" | "right";
  /** Open the library drawer to load this player. */
  onLoad: () => void;
  /** Send the loaded track to the headphone cue player. */
  onPreview: () => void;
}) {
  const id = player.id;
  const live = useLive((s) => s.meter?.players?.find((p) => p.id === id));
  const [gain, setGain] = useState<number | null>(null);
  const item = player.item;
  const base = `/api/studio/players/${id}`;
  const isAuto = auto !== null;
  // Meter entries describe the Auto DJ deck only while the worker says so (avoids a stale frame).
  const liveFits = Boolean(live) && Boolean(live?.auto) === isAuto;
  /** Operator controls: off while the Auto DJ owns the deck. */
  const ctl = controls && !isAuto;
  const status = isAuto ? autoStatus(player, auto.note) : STATUS[player.status];
  const autoLevel = isAuto ? (liveFits && live?.level !== undefined ? live.level : auto.level) : 0;
  // Live position from the meter stream while the player runs; the state otherwise.
  const pos = player.status === "playing" && live && liveFits ? live.position : player.position;
  const dur = item?.duration ?? 0;
  const remaining = Math.max(0, dur - pos);
  const intro = item?.intro ?? null;
  const outro = item?.outro ?? null;
  const toIntro = intro !== null && pos < intro ? intro - pos : null;
  const toOutro = outro !== null && pos < outro ? outro - pos : null;
  const inOutro = outro !== null && pos >= outro;
  const onAir = player.status === "playing";
  /** Last 15 s on air: the countdowns blink red/yellow (yellow from 30 s). */
  const ending = onAir && Boolean(item) && remaining < 15;
  const pct = (v: number) => (dur > 0 ? Math.min(100, Math.max(0, (v / dur) * 100)) : 0);

  const seekAt = (e: MouseEvent<HTMLDivElement>) => {
    if (!ctl || !item || dur <= 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    const position = ((e.clientX - r.left) / r.width) * dur;
    void command(`${base}/seek`, { position: Math.max(0, Math.min(dur - 0.2, position)) });
  };
  const seekKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!ctl || !item) return;
    const step = e.shiftKey ? 10 : 2;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const position = Math.max(
        0,
        Math.min(dur - 0.2, pos + (e.key === "ArrowRight" ? step : -step)),
      );
      void command(`${base}/seek`, { position });
    }
  };
  const sendGain = () => {
    if (gain === null) return;
    void command(base, { gainDb: gain }, "PATCH").then(() => setGain(null));
  };
  const shownGain = gain ?? player.gainDb;
  // A library track dragged over the player (from the library drawer).
  const [dropOver, setDropOver] = useState(false);

  return (
    <section
      aria-label={`Player ${id}`}
      onDragOver={(e) => {
        if (!ctl || !isMediaDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = onAir ? "none" : "copy";
        if (!dropOver) setDropOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropOver(false);
      }}
      onDrop={(e) => {
        setDropOver(false);
        const dropped = droppedMedia(e);
        if (dropped === null || onAir) return;
        e.preventDefault();
        void command(
          `${base}/load`,
          dropped,
          "POST",
          `Loaded into ${id}${dropped.cuePoint ? ` at ${tenths(dropped.cuePoint)}` : ""}`,
        );
      }}
      // No own card: both players share one (Studio). On air: a red inner edge on this half.
      className={cx(
        "relative flex gap-3 rounded-lg p-4",
        onAir && auto?.note !== "emergency" && "bg-clip/5 ring-1 ring-inset ring-clip/60",
        auto?.note === "emergency" && "opacity-50 grayscale",
      )}
    >
      {dropOver ? (
        <div
          className={cx(
            "pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed font-display text-xl font-semibold",
            onAir ? "border-clip bg-clip/15 text-clip" : "border-tally bg-desk/80 text-tally",
          )}
          aria-hidden
        >
          {onAir ? `Player ${id} is on air` : `Drop to load into ${id}`}
        </div>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <header className="flex items-center gap-2">
          <span
            className={cx(
              "flex size-8 items-center justify-center rounded font-display text-xl font-bold",
              onAir ? "bg-clip text-white" : "bg-panel-2 text-legend",
            )}
          >
            {id}
          </span>
          <Badge tone={status.tone}>{status.label}</Badge>
          {isAuto ? <Badge tone="info">Auto DJ</Badge> : null}
          {auto?.note === "event" ? <Badge tone="warn">event</Badge> : null}
          {player.fading ? <Badge tone="warn">fading</Badge> : null}
          {player.loop ? <Badge tone="info">loop</Badge> : null}
          {player.autoNext ? <Badge tone="info">auto-next</Badge> : null}
          <span className="ml-auto font-display text-sm tnum text-faint">
            {dur ? tenths(dur) : ""}
          </span>
        </header>

        <div className="min-h-12">
          <p className="truncate font-display text-xl font-semibold leading-tight">
            {item ? item.title || trackLine(item) : "No track loaded"}
          </p>
          <p className="truncate text-sm text-muted">{item?.kind === "news" ? "" : item?.artist}</p>
        </div>

        {/* Timers: remaining is the one that matters on air. */}
        <div className="grid grid-cols-[1fr_auto] items-end gap-2">
          <div>
            <span className="text-xs uppercase tracking-wider text-faint">Remaining</span>
            <p
              className={cx(
                "font-display text-4xl font-semibold leading-none tnum",
                ending ? "end-flash" : onAir && remaining < 30 ? "text-tally" : "",
              )}
              aria-label={`Player ${id} remaining`}
            >
              −{tenths(item ? remaining : null)}
            </p>
          </div>
          <div className="text-right">
            <span className="text-xs uppercase tracking-wider text-faint">Elapsed</span>
            <p className="font-display text-2xl leading-none tnum text-muted">
              {tenths(item ? pos : null)}
            </p>
          </div>
        </div>
        <dl className="grid grid-cols-4 gap-2 text-center">
          <Timer
            label="Intro"
            value={toIntro}
            hint={intro === null ? "not set" : toIntro === null ? "vocals" : ""}
            accent="info"
          />
          <Timer
            label={inOutro ? "In outro" : "Outro"}
            value={inOutro ? remaining : toOutro}
            hint={outro === null ? "not set" : ""}
            accent="tally"
            flash={inOutro && ending}
          />
          <Timer label="Cue" value={item ? player.cuePoint : null} />
          <Timer
            label="Loop"
            value={player.loop && item ? Math.max(0, dur - player.cuePoint) : null}
            hint={player.loop ? "" : "off"}
          />
        </dl>

        {/* Progress: click or arrow keys to seek; markers for cue, intro and outro. */}
        <div
          role="slider"
          tabIndex={ctl && item ? 0 : -1}
          aria-label={`Player ${id} position`}
          aria-valuemin={0}
          aria-valuemax={Math.round(dur)}
          aria-valuenow={Math.round(pos)}
          aria-valuetext={`${tenths(pos)} of ${tenths(dur)}`}
          onClick={seekAt}
          onKeyDown={seekKey}
          className={cx(
            "relative h-6 overflow-hidden rounded bg-desk",
            ctl && item ? "cursor-pointer" : "",
          )}
        >
          {intro !== null ? (
            <span
              className="absolute inset-y-0 left-0 bg-info/20"
              style={{ width: `${pct(intro)}%` }}
            />
          ) : null}
          {outro !== null ? (
            <span
              className="absolute inset-y-0 right-0 bg-tally/15"
              style={{ left: `${pct(outro)}%` }}
            />
          ) : null}
          <span
            className={cx("absolute inset-y-0 left-0", onAir ? "bg-legend/35" : "bg-legend/20")}
            style={{ width: `${pct(pos)}%` }}
          />
          {item ? (
            <span
              className="absolute inset-y-0 w-0.5 bg-signal"
              style={{ left: `${pct(player.cuePoint)}%` }}
              title={`Cue ${tenths(player.cuePoint)}`}
            />
          ) : null}
          <span
            className="absolute inset-y-0 w-0.5 bg-legend"
            style={{ left: `${pct(pos)}%` }}
            aria-hidden
          />
        </div>

        {controls && isAuto ? (
          <div className="flex min-h-[5.5rem] items-start gap-2 rounded bg-desk px-3 py-2 text-sm text-muted">
            <Lock className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p className="flex-1">
              {auto.note === "emergency"
                ? "The emergency loop is on air."
                : "The Auto DJ plays in this deck. Take manual control to use it."}
            </p>
            <Button
              size="sm"
              tone="ghost"
              disabled={!item}
              onClick={onPreview}
              title="Pre-listen in your headphones"
            >
              <Headphones className="size-4" />
              <span className="sr-only">Pre-listen deck {id}</span>
            </Button>
          </div>
        ) : null}
        {ctl ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="lg"
                tone={onAir ? "default" : "primary"}
                disabled={!item}
                onClick={() => command(`${base}/${onAir && !player.fading ? "pause" : "play"}`)}
                aria-label={onAir && !player.fading ? `Pause player ${id}` : `Play player ${id}`}
              >
                {onAir && !player.fading ? (
                  <Pause className="size-5" />
                ) : (
                  <Play className="size-5" />
                )}
              </Button>
              <Button
                size="lg"
                disabled={!item || player.status === "loaded"}
                onClick={() => command(`${base}/stop`)}
                aria-label={`Stop player ${id} (back to cue)`}
                title="Stop and return to the cue point"
              >
                <Square className="size-4" fill="currentColor" />
              </Button>
              <Button
                size="lg"
                disabled={!onAir || player.fading}
                onClick={() => command(`${base}/fade`, { seconds: 3 })}
                title="Fade out over 3 s, then stop at the cue point"
              >
                <TrendingDown className="size-4" /> Fade
              </Button>
              <Button
                size="lg"
                tone="ghost"
                disabled={!item}
                onClick={() => command(base, { cuePoint: Math.max(0, pos) }, "PATCH")}
                title="Set the cue point to the current position"
              >
                <ArrowDownToLine className="size-4" /> Cue here
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                tone={player.loop ? "primary" : "default"}
                aria-pressed={player.loop}
                disabled={!item}
                onClick={() => command(base, { loop: !player.loop }, "PATCH")}
              >
                <Repeat className="size-4" /> Loop
              </Button>
              <Button
                size="sm"
                tone={player.autoNext ? "primary" : "default"}
                aria-pressed={player.autoNext}
                onClick={() => command(base, { autoNext: !player.autoNext }, "PATCH")}
                title={`When ${id} ends or fades out, start player ${id === "A" ? "B" : "A"}`}
              >
                <SkipForward className="size-4" /> Auto-next
              </Button>
              <Button
                size="sm"
                tone="ghost"
                disabled={!item || player.cuePoint === 0}
                onClick={() => command(base, { cuePoint: 0 }, "PATCH")}
              >
                Reset cue
              </Button>
              <span className="ml-auto flex gap-1">
                <Button
                  size="sm"
                  tone="ghost"
                  disabled={!item}
                  onClick={onPreview}
                  title="Pre-listen in your headphones"
                >
                  <Headphones className="size-4" />
                  <span className="sr-only">Pre-listen player {id}</span>
                </Button>
                <Button size="sm" disabled={onAir} onClick={onLoad}>
                  <FolderOpen className="size-4" /> Load
                </Button>
                <Button
                  size="sm"
                  tone="ghost"
                  disabled={!item || onAir}
                  onClick={() => command(`${base}/eject`)}
                  aria-label={`Eject player ${id}`}
                >
                  <Eject className="size-4" />
                </Button>
              </span>
            </div>
          </>
        ) : null}
      </div>

      {/* Fader, then meter, on the side facing the other player (A right, B left):
          the two meters meet in the middle. */}
      <div
        className={cx(
          "flex shrink-0 gap-3 border-line",
          side === "right" ? "border-l pl-3" : "order-first flex-row-reverse border-r pr-3",
        )}
      >
        <div className="flex flex-col items-center gap-1.5">
          <input
            id={`fader-${id}`}
            type="range"
            min={-40}
            max={6}
            step={0.5}
            disabled={!ctl}
            value={Math.max(-40, shownGain)}
            onChange={(e) => {
              const v = Number(e.target.value);
              setGain(v <= -40 ? -60 : v);
            }}
            onPointerUp={sendGain}
            onKeyUp={sendGain}
            onDoubleClick={() => ctl && command(base, { gainDb: 0 }, "PATCH")}
            aria-label={`Player ${id} fader`}
            title="Double-click for 0 dB"
            // Vertical, bottom = −∞ (writing-mode range inputs: Chrome, Edge, Firefox, Safari 17+).
            className="min-h-0 w-6 flex-1 accent-tally [direction:rtl] [writing-mode:vertical-lr]"
          />
          <span className="font-display text-sm tnum">
            {shownGain <= -60 ? "−∞" : `${shownGain > 0 ? "+" : ""}${shownGain.toFixed(1)}`}
          </span>
          <label htmlFor={`fader-${id}`} className="text-xs text-muted">
            Fader
          </label>
        </div>
        {isAuto ? <AutoLevelBar level={autoLevel} deck={id} /> : null}
        <VuBar
          vertical
          scaleSide={side === "right" ? "left" : "right"}
          label={`Level ${id}`}
          peak={liveFits ? (live?.peak ?? -120) : -120}
          ch={liveFits ? live?.ch : undefined}
        />
      </div>
    </section>
  );
}

/**
 * Thin vertical bar next to the fader: the Auto DJ level of this deck (0–100 %). It drops
 * as the outgoing track fades out during a crossfade.
 */
function AutoLevelBar({ level, deck }: { level: number; deck: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, level)) * 100);
  return (
    <div
      className="flex flex-col items-center gap-1.5"
      role="meter"
      aria-label={`Auto DJ level deck ${deck}`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      title={`Auto DJ level ${pct}%`}
    >
      <div className="relative w-1.5 flex-1 overflow-hidden rounded-full bg-desk">
        <span
          className="absolute inset-x-0 bottom-0 rounded-full bg-info transition-[height] duration-100 ease-linear"
          style={{ height: `${pct}%` }}
        />
      </div>
      <span className="text-[10px] uppercase tracking-wider text-faint">Auto</span>
    </div>
  );
}

function Timer({
  label,
  value,
  hint,
  accent,
  flash = false,
}: {
  label: string;
  value: number | null;
  hint?: string;
  accent?: "info" | "tally";
  /** Blink red/yellow (the last seconds of the track). */
  flash?: boolean;
}) {
  const active = value !== null;
  return (
    <div className="rounded bg-desk px-1.5 py-1">
      <dt className="text-[11px] uppercase tracking-wider text-faint">{label}</dt>
      <dd
        className={cx(
          "font-display text-lg leading-tight tnum",
          !active
            ? "text-faint"
            : flash
              ? "end-flash"
              : accent === "info"
                ? "text-info"
                : accent === "tally"
                  ? "text-tally"
                  : "text-legend",
        )}
      >
        {active ? tenths(value) : hint || "–"}
      </dd>
    </div>
  );
}
