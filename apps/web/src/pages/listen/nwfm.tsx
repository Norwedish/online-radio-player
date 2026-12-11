/**
 * NWFM public site building blocks, shared by the listen page and the public
 * schedule: station data (one now-playing query + WebSocket per page, polling
 * as fallback), the site header/footer, artwork with generated fallbacks, the
 * EQ visual and the floating mini player that keeps the stream in reach on
 * every public page. The audio itself lives in hooks/player.ts, outside React,
 * so it keeps playing across page changes.
 */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Loader2, Menu, Pause, Play, X } from "lucide-react";
import { isActive, loadStreams, streamMeter, togglePlay, usePlayer } from "../../hooks/player";
import { useElementMeter } from "../../lib/audio-meter";
import { get } from "../../lib/api";

/* ── Data ─────────────────────────────────────────────────────────────── */

export interface NowPlayingResponse {
  station: {
    name: string;
    timezone?: string;
    logoUrl: string | null;
    colors: Record<string, string>;
  };
  nowPlaying: {
    title: string;
    artist: string;
    kind: string;
    artworkUrl: string | null;
    startedAt: string;
    duration: number;
    isRequest: boolean;
  } | null;
  next: { title: string; artist: string; kind: string }[];
  live: { active: boolean; dj: string | null };
  listeners: number;
  onAir: boolean;
  streams: {
    mounts: {
      mount: string;
      url: string;
      codec: string;
      bitrate: string;
      contentType: string;
      primary: boolean;
    }[];
    hls: string | null;
  };
}

/**
 * Now playing: polled every 15 s as a fallback, refreshed at once on the
 * public WebSocket's `public:now-playing` event. The socket reconnects with
 * backoff, and a reconnect refreshes too (events may have been missed).
 * Listener request statuses are refreshed on the same event, because a
 * request changes state when it goes on air.
 */
export function useNowPlaying() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["np"],
    queryFn: () => get<NowPlayingResponse>("/api/public/now-playing"),
    refetchInterval: 15_000,
  });
  const { refetch } = q;
  useEffect(() => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let delay = 1_000;
    let stopped = false;
    let opened = false;
    const open = () => {
      ws = new WebSocket(`${proto}://${location.host}/ws`);
      ws.onopen = () => {
        delay = 1_000;
        if (opened) void refetch(); // a reconnect: catch up on what we missed
        opened = true;
      };
      ws.onmessage = (e) => {
        try {
          if ((JSON.parse(String(e.data)) as { type: string }).type === "public:now-playing") {
            void refetch();
            void qc.invalidateQueries({ queryKey: ["req-status"] });
          }
        } catch {
          // not JSON: ignore
        }
      };
      ws.onerror = () => ws?.close();
      ws.onclose = () => {
        if (stopped) return;
        timer = setTimeout(open, delay);
        delay = Math.min(delay * 2, 30_000);
      };
    };
    open();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      ws?.close();
      ws = null;
    };
  }, [refetch, qc]);
  return q;
}

/** Kept for other branded pages: station colours as CSS variables. */
export function brandStyle(colors: Record<string, string> | undefined): CSSProperties {
  return {
    "--brand": colors?.primary ?? "#d8ff36",
    "--brand-bg": colors?.background ?? "#101113",
  } as CSSProperties;
}

const StationContext = createContext<ReturnType<typeof useNowPlaying> | null>(null);

export function useStation() {
  const ctx = useContext(StationContext);
  if (!ctx) throw new Error("useStation outside <PublicShell>");
  return ctx;
}

/* ── Helpers ──────────────────────────────────────────────────────────── */

/** Scrolls to the request form on the listen page and puts the cursor in the search. */
export function scrollToRequest(): void {
  const el = document.getElementById("request");
  if (!el) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  window.setTimeout(
    () => document.getElementById("req-search")?.focus({ preventScroll: true }),
    reduce ? 0 : 450,
  );
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/* ── Visual pieces ────────────────────────────────────────────────────── */

/** Station mark: lime disc + wordmark, or the configured logo. */
export function Logo({ size = "lg" }: { size?: "sm" | "lg" }) {
  const { data } = useStation();
  const name = data?.station.name;
  return (
    <Link
      to="/listen"
      className="group flex items-center gap-3"
      aria-label={name ? `${name} home` : "Home"}
    >
      {data?.station.logoUrl ? (
        <img
          src={data.station.logoUrl}
          alt=""
          className={size === "lg" ? "h-9 w-auto" : "h-7 w-auto"}
        />
      ) : (
        <span
          className={`${size === "lg" ? "size-7 md:size-8" : "size-6"} rounded-full bg-[var(--nwfm-accent)] shadow-[0_0_24px_rgba(216,255,54,0.45)] transition group-hover:shadow-[0_0_32px_rgba(216,255,54,0.7)]`}
          aria-hidden
        />
      )}
      <span
        className={`nwfm-display font-bold tracking-tight ${size === "lg" ? "text-2xl md:text-[1.9rem]" : "text-xl"}`}
      >
        {name ?? " "}.
      </span>
    </Link>
  );
}

/** A decorative waveform: mirrored bars, fading out at both ends. */
export function Waveform({
  bars = 96,
  seed = 7,
  className = "",
}: {
  bars?: number;
  seed?: number;
  className?: string;
}) {
  const heights = useMemo(
    () =>
      Array.from({ length: bars }, (_, i) => {
        const x = i / bars;
        const env = Math.sin(Math.PI * x) ** 0.8;
        const n =
          0.55 * Math.abs(Math.sin(i * 0.37 + seed)) +
          0.3 * Math.abs(Math.sin(i * 1.13 + seed * 2)) +
          0.15 * Math.abs(Math.sin(i * 2.71 + seed * 3));
        return 6 + env * n * 92;
      }),
    [bars, seed],
  );
  return (
    <svg
      viewBox={`0 0 ${bars * 6} 100`}
      preserveAspectRatio="none"
      className={`pointer-events-none text-[var(--nwfm-accent)] ${className}`}
      aria-hidden
    >
      {heights.map((h, i) => (
        <rect
          key={i}
          x={i * 6 + 1}
          y={(100 - h) / 2}
          width={2.6}
          height={h}
          rx={1.3}
          fill="currentColor"
        />
      ))}
    </svg>
  );
}

/** Artwork for a track, or a generated cover when there is none (or it fails to load). */
export function Cover({
  src,
  seed,
  className = "",
  variant = "colour",
}: {
  src: string | null | undefined;
  seed: string;
  className?: string;
  /** "station": the monochrome NWFM cover with a lime block (hero fallback). */
  variant?: "colour" | "station";
}) {
  const [failed, setFailed] = useState<string | null>(null);
  if (src && failed !== src)
    return (
      <img
        key={src}
        src={src}
        alt=""
        loading="lazy"
        onError={() => setFailed(src)}
        className={`nwfm-fade-in object-cover ${className}`}
      />
    );
  return <GeneratedCover seed={seed} variant={variant} className={className} />;
}

function GeneratedCover({
  seed,
  variant,
  className,
}: {
  seed: string;
  variant: "colour" | "station";
  className: string;
}) {
  const h = hash(seed || "nwfm");
  if (variant === "station") {
    const x = 30 + (h % 25);
    const y = 34 + ((h >> 5) % 20);
    return (
      <div
        className={`relative overflow-hidden bg-[#2a2b2e] ${className}`}
        style={{
          backgroundImage:
            "radial-gradient(120% 90% at 30% 10%, #e9e9e6 0%, #9a9b9c 35%, #3a3b3e 70%, #1b1c20 100%)",
        }}
        aria-hidden
      >
        <div
          className="absolute inset-0 opacity-40 mix-blend-multiply"
          style={{
            backgroundImage:
              "repeating-linear-gradient(90deg, rgba(0,0,0,0.25) 0 1px, transparent 1px 7px)",
          }}
        />
        <div
          className="absolute bg-[var(--nwfm-accent)] opacity-95 shadow-[0_0_40px_rgba(216,255,54,0.25)]"
          style={{ left: `${x}%`, top: `${y}%`, width: "34%", height: "30%" }}
        />
      </div>
    );
  }
  const h1 = h % 360;
  const h2 = (h1 + 40 + ((h >> 9) % 120)) % 360;
  const h3 = (h1 + 180 + ((h >> 3) % 60)) % 360;
  const cx = 20 + ((h >> 4) % 60);
  const cy = 20 + ((h >> 12) % 60);
  return (
    <div
      className={className}
      style={{
        backgroundImage: [
          `radial-gradient(circle at ${cx}% ${cy}%, hsl(${h1} 95% 66%) 0%, transparent 46%)`,
          `radial-gradient(circle at ${100 - cx}% ${100 - cy}%, hsl(${h3} 90% 55% / 0.9) 0%, transparent 52%)`,
          `linear-gradient(${(h >> 6) % 360}deg, hsl(${h2} 75% 38%), hsl(${h1} 60% 14%))`,
        ].join(","),
      }}
      aria-hidden
    />
  );
}

/** Bar heights (px at full size) of the EQ next to the play button. */
const EQ_PATTERN = [0.42, 0.7, 0.52, 0.95, 0.6, 0.82, 0.38, 1, 0.66, 0.88, 0.5, 0.74];

/**
 * Lime EQ bars. With a level meter on the stream (most browsers) they follow
 * the real loudness; otherwise (Safari, or idle) they animate or rest.
 */
export function EqBars({
  height = 40,
  bars = EQ_PATTERN.length,
  className = "",
}: {
  height?: number;
  bars?: number;
  className?: string;
}) {
  const status = usePlayer((s) => s.status);
  const playing = status === "playing" || status === "buffering";
  const levels = useElementMeter(streamMeter, status === "playing");
  const metered = status === "playing" && streamMeter() !== null;
  const now = metered ? performance.now() / 1000 : 0;
  const level = metered
    ? Math.min(1, Math.max(0, (Math.max(levels[0].rms, levels[1].rms) + 42) / 36))
    : 0;
  return (
    <div className={`flex items-end gap-[3px] ${className}`} style={{ height }} aria-hidden>
      {Array.from({ length: bars }, (_, i) => {
        const base = EQ_PATTERN[i % EQ_PATTERN.length] ?? 0.6;
        let scale = playing ? base : 0.22 + base * 0.12;
        if (metered) {
          const wobble = 0.55 + 0.45 * Math.abs(Math.sin(now * (2.2 + i * 0.37) + i * 1.7));
          scale = Math.max(0.12, Math.min(1, base * (0.25 + 0.95 * level) * wobble + 0.08));
        }
        return (
          <span
            key={i}
            className={`w-[4px] rounded-full ${
              playing ? "bg-[var(--nwfm-accent)]" : "bg-white/15"
            } ${playing && !metered ? "nwfm-eq" : ""}`}
            style={{
              height: `${Math.round(scale * height)}px`,
              animationDelay: `${(i * 97) % 600}ms`,
              transition: metered ? "height 90ms linear" : "height 300ms ease",
            }}
          />
        );
      })}
    </div>
  );
}

/** The round lime play/stop button (same labels everywhere: "Play live" / "Stop"). */
export function PlayButton({ size = "lg" }: { size?: "lg" | "md" | "sm" }) {
  const status = usePlayer((s) => s.status);
  const playing = status === "playing" || status === "buffering";
  const busy = status === "connecting" || status === "reconnecting";
  const dims =
    size === "lg" ? "size-[4.5rem] md:size-[5.25rem]" : size === "md" ? "size-14" : "size-11";
  const icon = size === "lg" ? "size-8 md:size-9" : size === "md" ? "size-6" : "size-5";
  return (
    <button
      type="button"
      onClick={togglePlay}
      aria-label={isActive(status) ? "Stop" : "Play live"}
      className={`group relative flex ${dims} shrink-0 items-center justify-center rounded-full bg-[var(--nwfm-accent)] text-[#101113] shadow-[0_0_0_6px_rgba(216,255,54,0.08),0_14px_44px_-8px_rgba(216,255,54,0.55)] transition duration-200 hover:scale-[1.04] hover:shadow-[0_0_0_9px_rgba(216,255,54,0.12),0_18px_54px_-6px_rgba(216,255,54,0.7)] active:scale-95`}
    >
      {playing ? (
        <span
          className="nwfm-ping absolute inset-0 rounded-full border-2 border-[var(--nwfm-accent)]"
          aria-hidden
        />
      ) : null}
      {busy ? (
        <Loader2 className={`${icon} animate-spin`} />
      ) : playing ? (
        <Pause className={icon} fill="currentColor" strokeWidth={0} />
      ) : (
        <Play className={`${icon} ml-1`} fill="currentColor" strokeWidth={0} />
      )}
    </button>
  );
}

/* ── Header / footer ──────────────────────────────────────────────────── */

const navLink =
  "relative text-[15px] font-medium transition hover:text-[var(--nwfm-accent)] after:absolute after:-bottom-1.5 after:left-0 after:h-[2px] after:w-full after:origin-left after:scale-x-0 after:rounded-full after:bg-[var(--nwfm-accent)] after:transition-transform hover:after:scale-x-100";

/** Request link: scrolls on the listen page, navigates there from elsewhere. */
function useRequestNav() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  return (e?: { preventDefault(): void }) => {
    e?.preventDefault();
    if (pathname === "/listen") scrollToRequest();
    else void navigate("/listen#request");
  };
}

export function SiteHeader() {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const toRequest = useRequestNav();
  useEffect(() => setOpen(false), [pathname]);
  return (
    <header className="relative z-20">
      <div className="flex h-[4.5rem] items-center gap-4 px-5 md:h-[5.25rem] md:px-10">
        <Logo />
        <nav aria-label="Site" className="ml-auto hidden items-center gap-9 md:flex">
          <Link
            to="/listen/schedule"
            className={`${navLink} ${pathname === "/listen/schedule" ? "text-[var(--nwfm-accent)] after:scale-x-100" : "text-white/85"}`}
            aria-current={pathname === "/listen/schedule" ? "page" : undefined}
          >
            Schedule
          </Link>
          <a href="/listen#request" onClick={toRequest} className={`${navLink} text-white/85`}>
            Request a song
          </a>
        </nav>
        <button
          type="button"
          className="ml-auto flex size-10 items-center justify-center rounded-full text-white/85 transition hover:bg-white/5 md:hidden"
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
          aria-controls="nwfm-menu"
          onClick={() => setOpen(!open)}
        >
          {open ? <X className="size-6" /> : <Menu className="size-6" />}
        </button>
      </div>
      {open ? (
        <nav
          id="nwfm-menu"
          aria-label="Site"
          className="nwfm-drop absolute inset-x-3 top-[4.25rem] flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#1b1c20]/95 p-2 shadow-[0_30px_60px_-20px_rgba(0,0,0,0.9)] backdrop-blur-xl md:hidden"
        >
          <Link
            to="/listen"
            className="rounded-xl px-4 py-3 text-base font-medium hover:bg-white/5"
          >
            Listen live
          </Link>
          <Link
            to="/listen/schedule"
            className="rounded-xl px-4 py-3 text-base font-medium hover:bg-white/5"
          >
            Schedule
          </Link>
          <a
            href="/listen#request"
            onClick={(e) => {
              setOpen(false);
              toRequest(e);
            }}
            className="rounded-xl px-4 py-3 text-base font-medium hover:bg-white/5"
          >
            Request a song
          </a>
          <Link
            to="/admin"
            className="rounded-xl px-4 py-3 text-base font-medium text-white/50 hover:bg-white/5"
          >
            Studio sign-in
          </Link>
        </nav>
      ) : null}
    </header>
  );
}

export function SiteFooter() {
  const { data } = useStation();
  return (
    <footer className="nwfm-card relative mt-4 overflow-hidden rounded-[22px]">
      <Waveform
        bars={110}
        seed={3}
        className="absolute inset-y-3 left-[40%] hidden h-[calc(100%-1.5rem)] w-[24%] opacity-[0.25] lg:block"
      />
      <div className="relative flex flex-col gap-5 px-6 py-6 md:flex-row md:items-center md:gap-12 md:px-8">
        <Logo size="sm" />
        <nav aria-label="Footer" className="flex flex-wrap gap-x-8 gap-y-2 text-sm text-white/85">
          <Link to="/listen/schedule" className="transition hover:text-[var(--nwfm-accent)]">
            Schedule
          </Link>
          <Link
            to="/admin"
            className="inline-flex items-center gap-1.5 transition hover:text-[var(--nwfm-accent)]"
          >
            Studio sign-in <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        </nav>
        <p className="text-xs text-white/55 md:ml-auto md:text-[13px]">
          © {new Date().getFullYear()} {data?.station.name}. 24/7 independent radio.
        </p>
      </div>
    </footer>
  );
}

/* ── Mini player ──────────────────────────────────────────────────────── */

/** Floating player bar: shown on pages without the big player, or once it scrolls away. */
export function MiniBar({ visible }: { visible: boolean }) {
  const { data } = useStation();
  const status = usePlayer((s) => s.status);
  const np = data?.nowPlaying;
  const statusText =
    status === "connecting"
      ? "Connecting…"
      : status === "buffering"
        ? "Buffering…"
        : status === "reconnecting"
          ? "Reconnecting…"
          : status === "error"
            ? "Stream unavailable"
            : status === "playing"
              ? "Playing live"
              : data?.live.active
                ? `Live${data.live.dj ? ` with ${data.live.dj}` : ""}`
                : "On air now";
  return (
    <div
      className={`fixed inset-x-3 bottom-3 z-30 mx-auto max-w-[680px] transition duration-300 md:bottom-5 ${
        visible ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-6 opacity-0"
      }`}
      inert={!visible}
      role="region"
      aria-label="Mini player"
    >
      <div className="flex items-center gap-3 rounded-2xl border border-white/10 bg-[#1b1c20]/90 p-2 pr-3 shadow-[0_24px_60px_-18px_rgba(0,0,0,0.95)] backdrop-blur-xl">
        <Cover
          src={np?.artworkUrl}
          seed={`${np?.artist}${np?.title}`}
          variant="station"
          className="size-12 shrink-0 rounded-xl"
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{np?.title ?? data?.station.name}</p>
          <p className="truncate text-xs text-white/55">
            <span
              className={
                status === "error"
                  ? "text-[#ff8a6b]"
                  : status === "playing"
                    ? "text-[var(--nwfm-accent)]"
                    : ""
              }
            >
              {statusText}
            </span>
            {np?.artist ? ` · ${np.artist}` : ""}
          </p>
        </div>
        <EqBars height={22} bars={7} className="hidden sm:flex" />
        <PlayButton size="sm" />
      </div>
    </div>
  );
}

/* ── Shell ────────────────────────────────────────────────────────────── */

/**
 * Wraps a public page: page background, station data for the children, the
 * footer and the floating mini player. `mini` decides when the bar shows.
 */
export function PublicShell({ children, mini }: { children: ReactNode; mini: boolean }) {
  const np = useNowPlaying();
  useEffect(() => {
    void loadStreams();
  }, []);
  return (
    <StationContext.Provider value={np}>
      <div className="nwfm relative min-h-screen overflow-x-clip bg-[var(--nwfm-bg)] text-white">
        <div className="nwfm-backdrop pointer-events-none absolute inset-0" aria-hidden />
        <a
          href="#main"
          className="sr-only z-50 rounded-full bg-[var(--nwfm-accent)] px-4 py-2 font-semibold text-black focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
        >
          Skip to content
        </a>
        <div className="relative mx-auto flex max-w-[1280px] flex-col px-3 pb-28 pt-3 md:px-6 md:pb-32 md:pt-6">
          {children}
          <SiteFooter />
        </div>
        <MiniBar visible={mini} />
      </div>
    </StationContext.Provider>
  );
}
