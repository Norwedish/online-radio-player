/**
 * Public listener page (PLAN §5.8 / M11.1–M11.3): NWFM-branded player with
 * MP3/Opus/AAC and an HLS fallback, now playing, coming up, recently played
 * and the request form with live status.
 *
 * Visual direction (NWFM design board): premium underground radio — near-black
 * base, charcoal panels, acid-lime accent, Space Grotesk display, Barlow
 * Condensed section heads, Inter body, big artwork, subtle motion.
 * Behaviour: the audio lives in hooks/player.ts (keeps playing across pages),
 * live data arrives over the public WebSocket with polling as fallback
 * (nwfm.tsx), request statuses come from the server and the last five
 * request ids are kept in localStorage. All times use the station timezone.
 */
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  Check,
  ChevronDown,
  Music2,
  Newspaper,
  Search,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { setMount, setMuted, setVolume, usePlayer } from "../../hooks/player";
import { api, errorMessage, get } from "../../lib/api";
import { clock } from "../../lib/format";
import {
  Cover,
  EqBars,
  PlayButton,
  PublicShell,
  SiteHeader,
  Waveform,
  scrollToRequest,
  useStation,
} from "./nwfm";

/* ── Local request memory (last five ids) ─────────────────────────────── */

function readRequests(): number[] {
  try {
    return JSON.parse(localStorage.getItem("radio-requests") ?? "[]") as number[];
  } catch {
    return [];
  }
}
function writeRequests(ids: number[]): void {
  try {
    localStorage.setItem("radio-requests", JSON.stringify(ids.slice(-5)));
  } catch {
    // storage unavailable (private mode): status is still shown for this visit
  }
}

/* ── Page ─────────────────────────────────────────────────────────────── */

export default function Listen() {
  // The floating mini player shows once the big player scrolls out of view.
  const [heroVisible, setHeroVisible] = useState(true);
  return (
    <PublicShell mini={!heroVisible}>
      <ListenPage onHeroVisible={setHeroVisible} />
    </PublicShell>
  );
}

function ListenPage({ onHeroVisible }: { onHeroVisible: (v: boolean) => void }) {
  const { data: d } = useStation();
  const [mine, setMine] = useState<number[]>(readRequests);

  useEffect(() => {
    if (d?.station.name)
      document.title = d.nowPlaying
        ? `${d.nowPlaying.artist ? `${d.nowPlaying.artist} – ` : ""}${d.nowPlaying.title} · ${d.station.name}`
        : d.station.name;
  }, [d]);

  // Arriving from another page via "Request a song" (/listen#request).
  useEffect(() => {
    if (location.hash !== "#request") return;
    const t = window.setTimeout(scrollToRequest, 250);
    return () => window.clearTimeout(t);
  }, []);

  return (
    <main id="main" className="flex flex-col gap-4">
      <section className="nwfm-card nwfm-rise relative overflow-hidden rounded-[22px]">
        <Waveform
          bars={120}
          seed={11}
          className="nwfm-glow absolute left-[36%] top-0 hidden h-[5.25rem] w-[40%] opacity-[0.32] md:block"
        />
        <SiteHeader />
        <div className="mx-5 h-px bg-white/[0.07] md:mx-10" aria-hidden />
        <NowPlaying onHeroVisible={onHeroVisible} />
        <div className="h-px bg-white/[0.07]" aria-hidden />
        <div className="grid lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1.3fr)_minmax(0,0.9fr)]">
          <UpNext />
          <RecentlyPlayed />
          <PromoCard />
        </div>
      </section>

      <section
        id="request"
        aria-labelledby="req-title"
        className="grid scroll-mt-4 gap-4 lg:grid-cols-[minmax(0,1.62fr)_minmax(0,1fr)]"
      >
        <RequestForm mine={mine} setMine={setMine} />
        <YourRequests mine={mine} />
      </section>
    </main>
  );
}

/* ── Now playing ──────────────────────────────────────────────────────── */

const STATUS_LINE: Record<string, string> = {
  connecting: "Connecting…",
  buffering: "Buffering…",
  reconnecting: "Reconnecting…",
  playing: "Playing live",
  error: "Stream unavailable",
};

function NowPlaying({ onHeroVisible }: { onHeroVisible: (v: boolean) => void }) {
  const { data: d, isLoading } = useStation();
  const status = usePlayer((s) => s.status);
  const np = d?.nowPlaying;
  const controls = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = controls.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => onHeroVisible(e?.isIntersecting ?? true), {
      threshold: 0,
    });
    io.observe(el);
    return () => io.disconnect();
  }, [onHeroVisible]);

  const listeners = `${(d?.listeners ?? 0).toLocaleString("en-US")} listening`;

  return (
    <section
      aria-label="Now playing"
      className="grid gap-7 px-5 pb-8 pt-5 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] md:gap-10 md:px-10 md:py-9 lg:grid-cols-[17rem_minmax(0,1fr)]"
    >
      <div className="relative mx-auto w-full max-w-[26rem] md:max-w-none">
        <div
          className="absolute -inset-6 rounded-[2rem] bg-[var(--nwfm-accent)]/[0.07] blur-3xl"
          aria-hidden
        />
        <Cover
          key={np ? `${np.startedAt}` : "none"}
          src={np?.artworkUrl}
          seed={np ? `${np.artist}${np.title}` : "nwfm"}
          variant="station"
          className="relative aspect-square w-full rounded-[14px] shadow-[0_30px_70px_-25px_rgba(0,0,0,0.95)] ring-1 ring-white/10"
        />
      </div>

      <div className="flex min-w-0 flex-col justify-center">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <OnAirPill />
          {np?.isRequest ? (
            <>
              <span className="hidden items-center gap-2 text-white/30 sm:flex" aria-hidden>
                <span className="text-xs">+</span>
                <span className="h-px w-5 bg-white/25" />
              </span>
              <span className="nwfm-cond rounded-full bg-[var(--nwfm-accent)] px-3 py-[3px] text-[13px] font-bold uppercase tracking-wide text-[#101113]">
                Listener request
              </span>
            </>
          ) : null}
        </div>

        <h1
          className="nwfm-display mt-4 break-words text-[clamp(2.4rem,5.4vw,4.4rem)] font-bold leading-[1.02] tracking-[-0.02em]"
          aria-live="polite"
        >
          {np?.title ?? (isLoading ? " " : "Music")}
        </h1>
        <p className="nwfm-display mt-1.5 truncate text-[clamp(1.35rem,2.6vw,2.15rem)] font-medium text-white/50">
          {np?.artist || " "}
        </p>

        <div
          ref={controls}
          className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-5 md:mt-8 lg:gap-x-8"
        >
          <div className="flex items-center gap-5 md:gap-6">
            <PlayButton />
            <EqBars height={40} />
            <div className="min-w-0" aria-live="polite">
              <p
                className={`nwfm-display text-[15px] font-bold md:text-base ${
                  status === "error"
                    ? "text-[#ff8a6b]"
                    : status === "idle"
                      ? "text-white"
                      : "text-[var(--nwfm-accent)]"
                }`}
              >
                {STATUS_LINE[status] ?? "Listen live"}
              </p>
              <p className="text-sm text-white/55">
                {status === "error" ? "Try another quality or come back in a minute." : listeners}
              </p>
            </div>
          </div>
          <div className="flex w-full items-center gap-4 sm:w-auto lg:ml-auto">
            <VolumeControl />
            <QualitySelect />
          </div>
        </div>
      </div>
    </section>
  );
}

function OnAirPill() {
  const { data: d } = useStation();
  if (d?.live.active)
    return (
      <span className="nwfm-cond inline-flex items-center gap-2 rounded-full bg-[var(--nwfm-accent)]/[0.12] py-1 pl-1.5 pr-3.5 text-[15px] font-bold uppercase tracking-wide text-[var(--nwfm-accent)] ring-1 ring-[var(--nwfm-accent)]/20 md:text-[17px]">
        <LiveDot />
        Live{d.live.dj ? ` with ${d.live.dj}` : ""}
      </span>
    );
  if (d && !d.onAir)
    return (
      <span className="nwfm-cond inline-flex items-center gap-2 rounded-full bg-white/[0.06] px-3.5 py-1 text-[15px] font-bold uppercase tracking-wide text-white/50 md:text-[17px]">
        Off air
      </span>
    );
  return (
    <span className="nwfm-cond inline-flex items-center gap-2 rounded-full bg-[var(--nwfm-accent)]/[0.12] py-1 pl-1.5 pr-3.5 text-[15px] font-bold uppercase tracking-wide text-[var(--nwfm-accent)] ring-1 ring-[var(--nwfm-accent)]/20 md:text-[17px]">
      <LiveDot />
      On air now
    </span>
  );
}

function LiveDot() {
  return (
    <span
      className="relative flex size-5 items-center justify-center rounded-full bg-[var(--nwfm-accent)]"
      aria-hidden
    >
      <span className="nwfm-live-dot size-2 rounded-full bg-[#101113]" />
    </span>
  );
}

function VolumeControl() {
  const volume = usePlayer((s) => s.volume);
  const muted = usePlayer((s) => s.muted);
  const shown = muted ? 0 : volume;
  const Icon = shown === 0 ? VolumeX : shown < 0.5 ? Volume1 : Volume2;
  return (
    <div className="flex flex-1 items-center gap-3 sm:flex-none">
      <button
        type="button"
        onClick={() => setMuted(!muted)}
        aria-label={muted ? "Unmute" : "Mute"}
        className="flex size-9 items-center justify-center rounded-full text-white/80 transition hover:bg-white/5 hover:text-white"
      >
        <Icon className="size-[22px]" />
      </button>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={shown}
        onChange={(e) => setVolume(Number(e.target.value))}
        aria-label="Volume"
        aria-valuetext={`${Math.round(shown * 100)}%`}
        className="nwfm-range w-full min-w-24 sm:w-28 lg:w-32"
        style={{ "--val": `${shown * 100}%` } as CSSProperties}
      />
    </div>
  );
}

function QualitySelect() {
  const mounts = usePlayer((s) => s.mounts);
  const mount = usePlayer((s) => s.mount);
  return (
    <div className="relative shrink-0">
      <select
        value={mount}
        onChange={(e) => setMount(e.target.value)}
        aria-label="Stream quality"
        className="h-10 cursor-pointer appearance-none rounded-lg border border-white/15 bg-[#141518] pl-3 pr-9 text-sm font-medium text-white/90 transition hover:border-white/30 focus:border-[var(--nwfm-accent)] focus:outline-none"
      >
        {mounts.map((m) => (
          <option key={m.mount} value={m.mount} className="bg-[#17191c]">
            {m.codec.toUpperCase()} {m.bitrate}
          </option>
        ))}
      </select>
      <ChevronDown
        className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-white/70"
        aria-hidden
      />
    </div>
  );
}

/* ── Up next / recently played / promo ────────────────────────────────── */

function SectionHead({ id, title, aside }: { id: string; title: string; aside?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <h2 id={id} className="nwfm-cond text-[1.65rem] font-bold uppercase leading-none">
        {title}
      </h2>
      {aside ? (
        <span className="nwfm-cond text-sm font-medium uppercase tracking-[0.12em] text-white/45">
          {aside}
        </span>
      ) : null}
    </div>
  );
}

function UpNext() {
  const { data: d } = useStation();
  const next = d?.next ?? [];
  return (
    <section
      aria-labelledby="up-next"
      className="px-5 py-7 md:px-10 lg:border-r lg:border-white/[0.07] lg:py-8"
    >
      <SectionHead id="up-next" title="Up next" aside="Coming up" />
      {next.length ? (
        <ol className="mt-5">
          {next.map((n, i) => (
            <li
              key={i}
              className="group -mx-2 grid grid-cols-[1.6rem_minmax(0,1.25fr)_minmax(0,1fr)_1.1rem] items-center gap-3 rounded-lg px-2 py-[11px] transition hover:bg-white/[0.04]"
            >
              <span className="text-sm tabular-nums text-white/40">
                {String(i + 1).padStart(2, "0")}
              </span>
              <span className="truncate text-[15px] font-semibold">
                {n.kind === "news" ? n.title || "News" : n.title}
              </span>
              <span className="truncate text-[13px] text-white/55">
                {n.kind === "news" ? n.artist || "Bulletin" : n.artist}
              </span>
              {n.kind === "news" ? (
                <Newspaper
                  className="size-[18px] text-white/50 transition group-hover:text-[var(--nwfm-accent)]"
                  aria-hidden
                />
              ) : (
                <Music2
                  className="size-[18px] text-white/50 transition group-hover:text-[var(--nwfm-accent)]"
                  aria-hidden
                />
              )}
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-5 text-sm text-white/45">The studio is lining up the next tracks.</p>
      )}
    </section>
  );
}

interface HistoryItem {
  title: string;
  artist: string;
  startedAt: string;
  artworkUrl: string | null;
}

function RecentlyPlayed() {
  const { data: d } = useStation();
  const np = d?.nowPlaying;
  const history = useQuery({
    queryKey: ["hist", np?.startedAt],
    queryFn: () => get<{ items: HistoryItem[] }>("/api/public/history?limit=9"),
  });
  // The history starts with the track that is on air now: skip it.
  const items = (history.data?.items ?? [])
    .filter(
      (h) =>
        !(
          np &&
          h.title === np.title &&
          Math.abs(Date.parse(h.startedAt) - Date.parse(np.startedAt)) < 10_000
        ),
    )
    .slice(0, 8);
  return (
    <section
      aria-labelledby="recent-played"
      className="border-t border-white/[0.07] py-7 lg:border-t-0 lg:py-8"
    >
      <div className="px-5 md:px-8">
        <SectionHead id="recent-played" title="Recently played" />
      </div>
      {items.length ? (
        <ul
          className="nwfm-scroll mt-5 flex snap-x snap-mandatory scroll-px-5 gap-4 overflow-x-auto px-5 pb-1 md:scroll-px-8 md:px-8"
          style={{
            maskImage: "linear-gradient(to right, #000 calc(100% - 2.5rem), transparent)",
            WebkitMaskImage: "linear-gradient(to right, #000 calc(100% - 2.5rem), transparent)",
          }}
        >
          {items.map((h, i) => (
            <li
              key={`${h.startedAt}-${i}`}
              className="group w-[calc((100%-3rem)/2.6)] shrink-0 snap-start sm:w-[calc((100%-3rem)/4)]"
            >
              <div className="overflow-hidden rounded-[10px] ring-1 ring-white/10">
                <Cover
                  src={h.artworkUrl}
                  seed={`${h.artist}${h.title}`}
                  className="aspect-square w-full transition duration-500 group-hover:scale-[1.06]"
                />
              </div>
              <p className="mt-2.5 truncate text-[13px] font-semibold">{h.title}</p>
              <p className="truncate text-xs text-white/55">{h.artist}</p>
              <p className="mt-1 text-[11px] tabular-nums text-white/40">
                {clock(Date.parse(h.startedAt), d?.station.timezone, false)}
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-5 px-5 text-sm text-white/45 md:px-8">
          {history.isLoading ? "Loading…" : "Nothing played yet today."}
        </p>
      )}
    </section>
  );
}

function PromoCard() {
  const { data: d } = useStation();
  return (
    <div className="p-3 pt-0 lg:pl-0 lg:pt-3">
      <aside
        aria-label="Request a song"
        className="group relative flex h-full min-h-[13rem] flex-col justify-between overflow-hidden rounded-2xl bg-[var(--nwfm-accent)] p-6 text-[#101113] md:p-7"
      >
        <MicArt className="pointer-events-none absolute -right-3 -top-6 h-[118%] w-auto rotate-[8deg] transition duration-700 group-hover:rotate-[4deg]" />
        <div className="relative max-w-[66%]">
          <h2 className="nwfm-cond text-[2rem] font-bold uppercase leading-[0.98] md:text-[2.15rem]">
            Your music.
            <br />
            Our radio.
          </h2>
          <p className="mt-4 text-[13px] font-medium leading-snug text-black/75">
            Got a track in mind?
            <br />
            Send it to the {d?.station.name ?? "radio"} studio.
          </p>
        </div>
        <a
          href="#request"
          onClick={(e) => {
            e.preventDefault();
            scrollToRequest();
          }}
          className="nwfm-cond relative mt-6 inline-flex items-center gap-2 self-start text-lg font-bold uppercase tracking-wide"
        >
          Request a song
          <ArrowRight className="size-5 transition group-hover:translate-x-1" aria-hidden />
        </a>
      </aside>
    </div>
  );
}

/** Studio condenser microphone in a shock mount, for the promo card. */
function MicArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 140 300" className={className} aria-hidden>
      <defs>
        <linearGradient id="mic-metal" x1="0" x2="1">
          <stop offset="0" stopColor="#0c0d0e" />
          <stop offset="0.35" stopColor="#3b3e43" />
          <stop offset="0.55" stopColor="#202226" />
          <stop offset="1" stopColor="#08090a" />
        </linearGradient>
        <pattern id="mic-mesh" width="5" height="5" patternUnits="userSpaceOnUse">
          <rect width="5" height="5" fill="#141518" />
          <circle cx="2.5" cy="2.5" r="1.25" fill="#50545a" />
        </pattern>
        <linearGradient id="mic-shade" x1="0" x2="1">
          <stop offset="0" stopColor="#000" stopOpacity="0.65" />
          <stop offset="0.4" stopColor="#000" stopOpacity="0" />
          <stop offset="0.7" stopColor="#fff" stopOpacity="0.08" />
          <stop offset="1" stopColor="#000" stopOpacity="0.7" />
        </linearGradient>
      </defs>
      {/* stand */}
      <rect x="64" y="200" width="12" height="100" fill="#151619" />
      {/* back of the shock mount */}
      <path d="M8 150 A62 18 0 0 1 132 150" fill="none" stroke="#111214" strokeWidth="6" />
      {/* body */}
      <rect x="34" y="20" width="72" height="190" rx="36" fill="url(#mic-metal)" />
      {/* grille */}
      <rect x="38" y="24" width="64" height="104" rx="32" fill="url(#mic-mesh)" />
      <rect x="38" y="24" width="64" height="104" rx="32" fill="url(#mic-shade)" />
      <rect x="38" y="70" width="64" height="3" fill="#2b2d31" />
      {/* band */}
      <rect x="34" y="128" width="72" height="10" fill="#5c6066" />
      <rect x="34" y="128" width="72" height="10" fill="url(#mic-shade)" />
      {/* front of the shock mount, with its elastic */}
      <path d="M8 150 A62 18 0 0 0 132 150" fill="none" stroke="#18191c" strokeWidth="6" />
      <path
        d="M14 156 L40 140 M126 156 L100 140 M36 165 L52 146 M104 165 L88 146"
        stroke="#26282c"
        strokeWidth="2"
      />
      <rect x="2" y="140" width="12" height="22" rx="3" fill="#0e0f11" />
      <rect x="126" y="140" width="12" height="22" rx="3" fill="#0e0f11" />
    </svg>
  );
}

/* ── Request form ─────────────────────────────────────────────────────── */

const field =
  "h-11 w-full rounded-lg border border-white/[0.09] bg-[#0f1012]/80 px-3.5 text-sm text-white placeholder:text-white/40 backdrop-blur-sm transition hover:border-white/20 focus:border-[var(--nwfm-accent)] focus:bg-[#0f1012] focus:outline-none focus:ring-2 focus:ring-[var(--nwfm-accent)]/15 disabled:cursor-not-allowed disabled:opacity-40";
const labelCls = "mb-1.5 block text-[13px] font-medium text-white/85";

type SearchIn = "both" | "artist" | "title";
interface LibraryHit {
  id: number;
  artist: string;
  title: string;
  album?: string | null;
  duration?: number | null;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

function Counter({ value, max, id }: { value: string; max: number; id: string }) {
  const near = value.length > max * 0.85;
  return (
    <span
      id={id}
      className={`tabular-nums ${near ? "text-[var(--nwfm-accent)]" : "text-white/35"}`}
      aria-live={near ? "polite" : "off"}
    >
      {value.length}/{max}
    </span>
  );
}

function RequestForm({ mine, setMine }: { mine: number[]; setMine: (ids: number[]) => void }) {
  const [q, setQ] = useState("");
  const [searchIn, setSearchIn] = useState<SearchIn>("both");
  const [picked, setPicked] = useState<LibraryHit | null>(null);
  const [free, setFree] = useState({ artist: "", title: "" });
  const [dedication, setDedication] = useState("");
  const [message, setMessage] = useState("");
  const [name, setName] = useState("");
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [openList, setOpenList] = useState(true);
  const listRef = useRef<HTMLUListElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const term = useDebounced(q.trim(), 220);

  const results = useQuery({
    queryKey: ["req-search", term],
    queryFn: () => get<{ items: LibraryHit[] }>(`/api/public/search?q=${encodeURIComponent(term)}`),
    enabled: term.length >= 2 && !picked,
  });
  const needle = term.toLowerCase();
  const hits = (results.data?.items ?? []).filter((r) =>
    searchIn === "artist"
      ? (r.artist ?? "").toLowerCase().includes(needle)
      : searchIn === "title"
        ? (r.title ?? "").toLowerCase().includes(needle)
        : true,
  );
  const showList = openList && !picked && term.length >= 2 && q.trim().length >= 2;

  const pick = (r: LibraryHit) => {
    setPicked(r);
    setOpenList(false);
    setSent(false);
  };

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      listRef.current?.querySelector("button")?.focus();
    } else if (e.key === "Escape") setOpenList(false);
  };
  const onListKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const buttons = [...(listRef.current?.querySelectorAll("button") ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      buttons[Math.min(i + 1, buttons.length - 1)]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (i <= 0) searchRef.current?.focus();
      else buttons[i - 1]?.focus();
    } else if (e.key === "Escape") {
      setOpenList(false);
      searchRef.current?.focus();
    }
  };

  const manualOk = free.artist.trim() !== "" && free.title.trim() !== "";
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSent(false);
    try {
      const body = picked
        ? { mediaId: picked.id }
        : { artist: free.artist.trim(), title: free.title.trim() };
      const r = await api<{ request: { id: number } }>("/api/public/requests", {
        method: "POST",
        body: {
          ...body,
          dedication: dedication || undefined,
          message: message || undefined,
          displayName: name || undefined,
          website: website || undefined,
        },
      });
      const ids = [...mine, r.request.id].slice(-5);
      setMine(ids);
      writeRequests(ids);
      setPicked(null);
      setQ("");
      setFree({ artist: "", title: "" });
      setDedication("");
      setMessage("");
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="nwfm-card nwfm-rise relative overflow-hidden rounded-[22px]">
      <ConsoleArt />
      <div className="relative p-6 md:p-10">
        <h2
          id="req-title"
          className="nwfm-cond text-[2.4rem] font-bold uppercase leading-none md:text-[2.9rem]"
        >
          Request a song
        </h2>
        <p className="mt-2 text-[15px] text-white/75">
          Find a track in our library or send it anyway…
        </p>

        <form onSubmit={submit} className="mt-6 max-w-[38rem]">
          {/* Library search */}
          <div className="flex gap-2">
            <div
              className="relative min-w-0 flex-1"
              onBlur={(e) => {
                // Close the results once focus leaves the search and its list.
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpenList(false);
              }}
            >
              {picked ? (
                <div className="flex h-11 items-center gap-3 rounded-lg border border-[var(--nwfm-accent)]/60 bg-[#151a08]/90 px-3.5 backdrop-blur-sm">
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--nwfm-accent)] text-black">
                    <Check className="size-3.5" strokeWidth={3} aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm">
                    <span className="font-semibold">{picked.artist}</span> – {picked.title}
                  </span>
                  <button
                    type="button"
                    className="flex shrink-0 items-center gap-1 text-[13px] text-white/60 transition hover:text-white"
                    onClick={() => {
                      setPicked(null);
                      setOpenList(true);
                      window.setTimeout(() => searchRef.current?.focus(), 0);
                    }}
                  >
                    <X className="size-3.5" aria-hidden />
                    Change
                  </button>
                </div>
              ) : (
                <>
                  <Search
                    className="pointer-events-none absolute left-3.5 top-1/2 z-10 size-4 -translate-y-1/2 text-white/55"
                    aria-hidden
                  />
                  <input
                    ref={searchRef}
                    id="req-search"
                    className={`${field} pl-10`}
                    placeholder="Search library…"
                    value={q}
                    onChange={(e) => {
                      setQ(e.target.value);
                      setOpenList(true);
                    }}
                    onKeyDown={onSearchKey}
                    onFocus={() => setOpenList(true)}
                    aria-label="Search the library"
                    aria-expanded={showList && hits.length > 0}
                    aria-controls="req-results"
                    autoComplete="off"
                  />
                </>
              )}
              {showList && hits.length ? (
                <ul
                  id="req-results"
                  ref={listRef}
                  onKeyDown={onListKey}
                  aria-label="Library results"
                  className="nwfm-drop absolute z-20 mt-1.5 max-h-72 w-full overflow-y-auto rounded-xl border border-white/10 bg-[#1b1c20]/95 p-1 shadow-[0_24px_60px_-18px_rgba(0,0,0,0.95)] backdrop-blur-xl"
                >
                  {hits.map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition hover:bg-white/[0.06] focus:bg-white/[0.08] focus:outline-none"
                        onClick={() => pick(r)}
                      >
                        <Music2 className="size-4 shrink-0 text-[var(--nwfm-accent)]" aria-hidden />
                        <span className="min-w-0 flex-1 truncate">
                          <span className="font-semibold">{r.artist}</span>
                          <span className="text-white/60"> – {r.title}</span>
                        </span>
                        {r.duration ? (
                          <span className="shrink-0 text-xs tabular-nums text-white/35">
                            {Math.floor(r.duration / 60)}:
                            {String(Math.round(r.duration % 60)).padStart(2, "0")}
                          </span>
                        ) : null}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {showList && results.isSuccess && hits.length === 0 ? (
                <p className="absolute z-10 mt-1.5 w-full rounded-xl border border-white/10 bg-[#1b1c20]/95 px-4 py-3 text-sm text-white/60 backdrop-blur-xl">
                  Not in the library? Enter it below — the studio will hunt it down.
                </p>
              ) : null}
            </div>
            <div className="relative shrink-0">
              <select
                value={searchIn}
                onChange={(e) => setSearchIn(e.target.value as SearchIn)}
                aria-label="Search in"
                disabled={Boolean(picked)}
                className={`${field} w-auto cursor-pointer appearance-none pr-9`}
              >
                <option value="both" className="bg-[#17191c]">
                  Artist – Title
                </option>
                <option value="artist" className="bg-[#17191c]">
                  Artist
                </option>
                <option value="title" className="bg-[#17191c]">
                  Title
                </option>
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-white/70"
                aria-hidden
              />
            </div>
          </div>

          {/* Manual entry */}
          <fieldset disabled={Boolean(picked)} className="mt-6">
            <legend className="mb-2 text-sm font-semibold">Or enter manually:</legend>
            <div className="grid gap-2 sm:grid-cols-2 sm:pr-[22%]">
              <div>
                <label htmlFor="req-artist" className="sr-only">
                  Artist
                </label>
                <input
                  id="req-artist"
                  className={field}
                  placeholder="Artist *"
                  value={free.artist}
                  onChange={(e) => setFree({ ...free, artist: e.target.value })}
                  maxLength={200}
                  required={!picked}
                />
              </div>
              <div>
                <label htmlFor="req-title-input" className="sr-only">
                  Title
                </label>
                <input
                  id="req-title-input"
                  className={field}
                  placeholder="Title *"
                  value={free.title}
                  onChange={(e) => setFree({ ...free, title: e.target.value })}
                  maxLength={200}
                  required={!picked}
                />
              </div>
            </div>
          </fieldset>

          {/* Extras */}
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <div>
              <div className="flex items-baseline justify-between">
                <label htmlFor="req-dedication" className={labelCls}>
                  Dedication <span className="text-white/50">(max 300)</span>
                </label>
                {dedication ? (
                  <Counter value={dedication} max={300} id="req-dedication-count" />
                ) : null}
              </div>
              <textarea
                id="req-dedication"
                className={`${field} h-[4.5rem] resize-none py-2.5`}
                placeholder="A dedication…"
                value={dedication}
                onChange={(e) => setDedication(e.target.value)}
                maxLength={300}
              />
            </div>
            <div>
              <div className="flex items-baseline justify-between">
                <label htmlFor="req-message" className={labelCls}>
                  Message <span className="text-white/50">(max 500)</span>
                </label>
                {message ? <Counter value={message} max={500} id="req-message-count" /> : null}
              </div>
              <textarea
                id="req-message"
                className={`${field} h-[4.5rem] resize-none py-2.5`}
                placeholder="Your message…"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                maxLength={500}
              />
            </div>
            <div>
              <label htmlFor="req-name" className={labelCls}>
                Name <span className="text-white/50">(max 80)</span>
              </label>
              <input
                id="req-name"
                className={field}
                placeholder="Your name (optional)"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
                autoComplete="nickname"
              />
            </div>
            <div className="flex items-end sm:justify-end">
              <button
                type="submit"
                disabled={busy || (!picked && !manualOk)}
                className="nwfm-cond group inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[var(--nwfm-accent)] px-8 text-lg font-bold uppercase tracking-wide text-[#101113] shadow-[0_10px_30px_-12px_rgba(216,255,54,0.6)] transition hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none sm:w-auto"
              >
                {busy ? "Sending…" : "Send request"}
                <ArrowRight
                  className="size-5 transition group-enabled:group-hover:translate-x-1"
                  aria-hidden
                />
              </button>
            </div>
          </div>

          {/* Honeypot: bots fill it, people never see it. */}
          <input
            tabIndex={-1}
            autoComplete="off"
            className="hidden"
            name="website"
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
            aria-hidden
          />

          {error ? (
            <p
              role="alert"
              className="mt-4 rounded-lg border border-[#ff8a6b]/30 bg-[#ff8a6b]/10 px-4 py-3 text-sm text-[#ffb39f]"
            >
              {error}
            </p>
          ) : null}
          {sent ? (
            <p
              role="status"
              className="nwfm-drop mt-4 flex items-center gap-2.5 rounded-lg border border-[var(--nwfm-accent)]/30 bg-[var(--nwfm-accent)]/10 px-4 py-3 text-sm text-[var(--nwfm-accent)]"
            >
              <Check className="size-4" strokeWidth={3} aria-hidden />
              Request sent — follow its status under Your requests.
            </p>
          ) : null}
        </form>
      </div>
    </div>
  );
}

/**
 * The green-lit mixing desk behind the request form: channel strips with
 * knobs, lit buttons, meters and faders, in perspective. Decoration only.
 */
function ConsoleArt() {
  const strips = 26;
  const W = strips * 40;
  // Fades the desk out towards the form (left) and the bottom of the card.
  const mask =
    "linear-gradient(to right, transparent 18%, rgba(0,0,0,0.55) 52%, #000 85%), linear-gradient(to bottom, #000 30%, transparent 92%)";
  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden"
      style={{
        maskImage: mask,
        WebkitMaskImage: mask,
        maskComposite: "intersect",
        WebkitMaskComposite: "source-in",
      }}
      aria-hidden
    >
      <div className="absolute -right-[8%] -top-[30%] h-[150%] w-[95%] origin-top-right opacity-80 [transform:perspective(1100px)_rotateX(42deg)_rotateZ(-10deg)]">
        <svg
          viewBox={`0 0 ${W} 600`}
          className="h-full w-full"
          preserveAspectRatio="xMaxYMin slice"
        >
          <defs>
            <radialGradient id="knob" cx="0.35" cy="0.3" r="0.8">
              <stop offset="0" stopColor="#6b7a38" />
              <stop offset="0.55" stopColor="#262c16" />
              <stop offset="1" stopColor="#0a0b06" />
            </radialGradient>
            <linearGradient id="cap" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="#e7ebd8" />
              <stop offset="1" stopColor="#6f755c" />
            </linearGradient>
            <radialGradient id="desk-light" cx="0.65" cy="0.25" r="0.7">
              <stop offset="0" stopColor="#d8ff36" stopOpacity="0.22" />
              <stop offset="1" stopColor="#d8ff36" stopOpacity="0" />
            </radialGradient>
          </defs>
          <rect width="100%" height="100%" fill="#0b0d07" />
          {Array.from({ length: strips }, (_, s) => {
            const x = s * 40;
            const cx = x + 20;
            const r = (n: number) => Math.abs(Math.sin(s * 12.9898 + n * 78.233) * 43758.5453) % 1;
            const lit = Math.round(r(9) * 10);
            return (
              <g key={s}>
                <rect
                  x={x + 2}
                  y={0}
                  width={36}
                  height={600}
                  rx={3}
                  fill="#10130a"
                  stroke="#20250f"
                />
                {[0, 1, 2, 3, 4, 5].map((k) => {
                  const cy = 26 + k * 34;
                  const a = -135 + r(k) * 270;
                  const rad = ((a - 90) * Math.PI) / 180;
                  return (
                    <g key={k}>
                      <circle cx={cx} cy={cy} r={11} fill="#050604" />
                      <circle cx={cx} cy={cy} r={9} fill="url(#knob)" stroke="#3d4722" />
                      <line
                        x1={cx}
                        y1={cy}
                        x2={cx + Math.cos(rad) * 7}
                        y2={cy + Math.sin(rad) * 7}
                        stroke="#d8ff36"
                        strokeOpacity={0.8}
                        strokeWidth={1.6}
                        strokeLinecap="round"
                      />
                    </g>
                  );
                })}
                {[0, 1, 2].map((b) => {
                  const on = r(b + 20) > 0.6;
                  return (
                    <rect
                      key={b}
                      x={cx - 9}
                      y={232 + b * 15}
                      width={18}
                      height={9}
                      rx={2}
                      fill={on ? "#d8ff36" : "#22280f"}
                      fillOpacity={on ? 0.85 : 1}
                    />
                  );
                })}
                {Array.from({ length: 10 }, (_, m) => (
                  <rect
                    key={m}
                    x={x + 31}
                    y={560 - m * 13}
                    width={4}
                    height={9}
                    rx={1}
                    fill={m < lit ? (m > 7 ? "#ffcf3a" : "#d8ff36") : "#1a1f0d"}
                  />
                ))}
                <rect x={cx - 2.5} y={300} width={5} height={270} rx={2.5} fill="#030402" />
                <rect
                  x={cx - 11}
                  y={310 + r(30) * 230}
                  width={22}
                  height={14}
                  rx={2.5}
                  fill="url(#cap)"
                />
                <rect x={cx - 11} y={316 + r(30) * 230} width={22} height={1.6} fill="#101113" />
              </g>
            );
          })}
          <rect width="100%" height="100%" fill="url(#desk-light)" />
        </svg>
      </div>
      <div className="absolute inset-0 bg-[var(--nwfm-accent)] opacity-[0.12] mix-blend-color" />
    </div>
  );
}

/* ── Your requests ────────────────────────────────────────────────────── */

const STATUS: Record<string, string> = {
  pending: "Waiting for the studio",
  approved: "Approved, coming up",
  played: "Played",
  rejected: "Not this time",
  expired: "Expired",
};

const STATUS_STYLE: Record<string, string> = {
  pending: "bg-[var(--nwfm-accent)] text-[#101113]",
  approved: "bg-[var(--nwfm-accent)] text-[#101113]",
  played: "bg-gradient-to-r from-[#7d8a3a] to-[#a9b955] text-[#101113]",
  rejected: "bg-[#ff9a3c] text-[#101113]",
  expired: "bg-[#5d6067] text-[#16171a]",
};

interface RequestStatus {
  id: number;
  status: string;
  artist: string | null;
  title: string | null;
  artworkUrl?: string | null;
}

function YourRequests({ mine }: { mine: number[] }) {
  const statuses = useQuery({
    queryKey: ["req-status", mine],
    queryFn: () =>
      Promise.all(
        mine.map((id) =>
          get<{ request: RequestStatus }>(`/api/public/requests/${id}`)
            .then((r) => r.request)
            .catch(() => null),
        ),
      ),
    enabled: mine.length > 0,
    refetchInterval: 30_000,
  });
  const rows = (statuses.data ?? []).filter((r): r is RequestStatus => Boolean(r));
  return (
    <aside
      aria-labelledby="mine-title"
      className="nwfm-card nwfm-rise flex flex-col rounded-[22px] p-6 md:p-7"
      style={{ animationDelay: "80ms" }}
    >
      <h2 id="mine-title" className="nwfm-cond text-[1.9rem] font-bold uppercase leading-none">
        Your requests
      </h2>
      <p className="mt-2 text-[13px] text-white/60">Last 5 requests</p>
      {rows.length ? (
        <ul className="mt-5 overflow-hidden rounded-xl border border-white/[0.06] bg-black/20">
          {[...rows].reverse().map((r) => (
            <li
              key={r.id}
              className="nwfm-drop flex items-center gap-3.5 border-b border-white/[0.06] px-3.5 py-3 last:border-0"
            >
              <Cover
                src={r.artworkUrl}
                seed={`${r.artist}${r.title}`}
                className="size-11 shrink-0 rounded-md ring-1 ring-white/10"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{r.artist || "Unknown artist"}</p>
                <p className="truncate text-xs text-white/55">{r.title}</p>
              </div>
              <span
                className={`nwfm-cond shrink-0 rounded-full px-3 py-[3px] text-[13px] font-bold ${
                  STATUS_STYLE[r.status] ?? "bg-white/10 text-white/70"
                }`}
              >
                {STATUS[r.status] ?? r.status}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <div className="mt-5 flex flex-1 flex-col items-center justify-center gap-4 rounded-xl border border-dashed border-white/10 px-6 py-10 text-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-[var(--nwfm-accent)]/10 text-[var(--nwfm-accent)]">
            <Music2 className="size-5" aria-hidden />
          </span>
          <p className="max-w-[16rem] text-sm text-white/55">
            {statuses.isLoading
              ? "Loading your requests…"
              : "No requests yet. Send one and follow it here, live from the studio."}
          </p>
        </div>
      )}
      {rows.length ? (
        <p className="mt-auto flex items-center gap-2 pt-5 text-xs text-white/45">
          <span
            className="nwfm-live-dot size-1.5 rounded-full bg-[var(--nwfm-accent)]"
            aria-hidden
          />
          Statuses update live from the studio.
        </p>
      ) : null}
    </aside>
  );
}
