/**
 * Public listener page (PLAN §5.8 / M11.1–M11.3): station-branded player with
 * MP3/Opus/AAC and an HLS fallback, now playing, next up, recently played and
 * the request form with live status.
 *
 * Visual direction (NWFM brief): near-black editorial layout, acid-lime
 * accent, Space Grotesk display + Inter body, large artwork, subtle motion.
 * All data, player and live-integration behaviour is unchanged.
 */
import { useEffect, useState, type CSSProperties, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Loader2, Pause, Play, Volume2, VolumeX } from "lucide-react";
import {
  isActive,
  loadStreams,
  setMount,
  setMuted,
  setVolume,
  streamMeter,
  togglePlay,
  usePlayer,
} from "../../hooks/player";
import { MiniVu } from "../../components/meters";
import { api, errorMessage, get } from "../../lib/api";
import { useElementMeter } from "../../lib/audio-meter";
import { clock } from "../../lib/format";

interface NowPlayingResponse {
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

export function useNowPlaying() {
  const q = useQuery({
    queryKey: ["np"],
    queryFn: () => get<NowPlayingResponse>("/api/public/now-playing"),
    refetchInterval: 15_000,
  });
  const { refetch } = q;
  useEffect(() => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    let ws: WebSocket | null = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onmessage = (e) => {
      try {
        if ((JSON.parse(String(e.data)) as { type: string }).type === "public:now-playing")
          void refetch();
      } catch {
        // ignore
      }
    };
    ws.onerror = () => ws?.close();
    return () => {
      ws?.close();
      ws = null;
    };
  }, [refetch]);
  return q;
}

export function brandStyle(colors: Record<string, string> | undefined): CSSProperties {
  return {
    "--brand": colors?.primary ?? "#ffb020",
    "--brand-bg": colors?.background ?? "#16181c",
  } as CSSProperties;
}

/** Shared field look for the request form. */
const field =
  "h-11 w-full rounded-xl border border-white/10 bg-black/30 px-4 text-sm text-white placeholder:text-white/30 transition focus:border-[var(--nwfm-accent)] focus:outline-none";

export default function Listen() {
  const np = useNowPlaying();
  const d = np.data;
  const history = useQuery({
    queryKey: ["hist", d?.nowPlaying?.startedAt],
    queryFn: () =>
      get<{
        items: { title: string; artist: string; startedAt: string; artworkUrl: string | null }[];
      }>("/api/public/history?limit=8"),
  });
  // Shared app-wide player (hooks/player.ts): keeps playing across page changes.
  const player = usePlayer((s) => s.status);
  const mount = usePlayer((s) => s.mount);
  const volume = usePlayer((s) => s.volume);
  const muted = usePlayer((s) => s.muted);

  useEffect(() => {
    void loadStreams();
  }, []);
  useEffect(() => {
    if (d?.station.name)
      document.title = d.nowPlaying
        ? `${d.nowPlaying.artist ? `${d.nowPlaying.artist} – ` : ""}${d.nowPlaying.title} · ${d.station.name}`
        : d.station.name;
  }, [d]);

  const np0 = d?.nowPlaying;
  const playing = player === "playing" || player === "buffering";
  const busy = player === "connecting" || player === "reconnecting";
  // Stereo level of the stream (measured in this browser; absent on Safari/iOS).
  const levels = useElementMeter(streamMeter, player === "playing");
  // Sent request ids, shared between the form and "Your requests" (persisted
  // in localStorage, last five).
  const [mine, setMine] = useState<number[]>(readRequests);

  return (
    <div className="nwfm min-h-screen bg-[#101113] text-white">
      <header className="sticky top-0 z-20 border-b border-white/5 bg-[#101113]/85 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-3 px-5">
          {d?.station.logoUrl ? (
            <img src={d.station.logoUrl} alt="" className="h-8 w-auto" />
          ) : (
            <span
              className="size-3 rounded-full bg-[var(--nwfm-accent)] shadow-[0_0_12px_rgba(216,255,54,0.8)]"
              aria-hidden
            />
          )}
          <Link to="/listen" className="nwfm-display text-xl font-bold tracking-tight">
            {d?.station.name ?? " "}
            <span className="text-[var(--nwfm-accent)]">.</span>
          </Link>
          <nav className="ml-auto flex items-center gap-6 text-sm text-white/55">
            <Link to="/listen/schedule" className="transition hover:text-[var(--nwfm-accent)]">
              Schedule
            </Link>
            <a href="#request" className="transition hover:text-[var(--nwfm-accent)]">
              Request a song
            </a>
          </nav>
        </div>
      </header>

      <main>
        <section
          className="nwfm-rise mx-auto max-w-6xl px-5 pt-10 md:pt-16"
          aria-label="Now playing"
        >
          <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,440px)_1fr]">
            <div className="relative">
              <div
                className="absolute -inset-8 rounded-full bg-[var(--nwfm-accent)]/10 blur-3xl"
                aria-hidden
              />
              <img
                src={np0?.artworkUrl ?? "/api/media/0/artwork"}
                alt=""
                className="relative aspect-square w-full rounded-2xl object-cover shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)] ring-1 ring-white/10"
              />
            </div>
            <div className="flex flex-col gap-6">
              <p className="flex flex-wrap items-center gap-2">
                {d?.live.active ? (
                  <span className="nwfm-display inline-flex items-center gap-2 rounded-full bg-[var(--nwfm-accent)] px-3 py-1 text-xs font-bold uppercase tracking-widest text-black">
                    <span className="nwfm-live-dot size-1.5 rounded-full bg-black" aria-hidden />
                    Live{d.live.dj ? ` with ${d.live.dj}` : ""}
                  </span>
                ) : d?.onAir ? (
                  <span className="nwfm-display rounded-full border border-white/15 px-3 py-1 text-xs font-bold uppercase tracking-widest text-white/70">
                    Now playing
                  </span>
                ) : (
                  <span className="nwfm-display rounded-full border border-white/15 px-3 py-1 text-xs font-bold uppercase tracking-widest text-white/40">
                    Off air
                  </span>
                )}
                {np0?.isRequest ? (
                  <span className="nwfm-display rounded-full border border-[var(--nwfm-accent)]/60 px-3 py-1 text-xs font-bold uppercase tracking-widest text-[var(--nwfm-accent)]">
                    Listener request
                  </span>
                ) : null}
              </p>
              <div>
                <h1
                  className="nwfm-display text-5xl font-bold leading-[0.95] tracking-tight md:text-7xl"
                  aria-live="polite"
                >
                  {np0?.title ?? (np.isLoading ? " " : "Music")}
                </h1>
                <p className="mt-3 text-xl text-white/50 md:text-2xl">{np0?.artist}</p>
              </div>

              <div className="flex flex-wrap items-center gap-x-6 gap-y-4">
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={isActive(player) ? "Stop" : "Play live"}
                  className="flex size-16 items-center justify-center rounded-full bg-[var(--nwfm-accent)] text-black shadow-[0_12px_40px_-10px_rgba(216,255,54,0.5)] transition hover:scale-105 hover:brightness-110 active:scale-95 md:size-20"
                >
                  {busy ? (
                    <Loader2 className="size-7 animate-spin md:size-8" />
                  ) : playing ? (
                    <Pause className="size-7 md:size-9" fill="currentColor" />
                  ) : (
                    <Play className="ml-1 size-7 md:size-9" fill="currentColor" />
                  )}
                </button>
                <div className="flex flex-col gap-3">
                  <span className="flex items-center gap-3 text-sm text-white/55">
                    {player === "playing" && streamMeter() ? (
                      <MiniVu ch={levels} label="Stream level" className="w-24" />
                    ) : null}
                    {player === "error"
                      ? "The stream can't be reached right now. Try another quality or come back in a minute."
                      : player === "buffering"
                        ? "Buffering…"
                        : player === "reconnecting"
                          ? "Reconnecting…"
                          : playing
                            ? "Playing live"
                            : `${d?.listeners ?? 0} listening`}
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setMuted(!muted)}
                      aria-label={muted ? "Unmute" : "Mute"}
                      className="text-white/55 transition hover:text-white"
                    >
                      {muted ? <VolumeX className="size-5" /> : <Volume2 className="size-5" />}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={volume}
                      onChange={(e) => setVolume(Number(e.target.value))}
                      aria-label="Volume"
                      className="w-32 accent-[#d8ff36] md:w-40"
                    />
                    <select
                      value={mount}
                      onChange={(e) => setMount(e.target.value)}
                      aria-label="Stream quality"
                      className="h-9 rounded-lg border border-white/10 bg-white/5 px-2 text-sm text-white/70 focus:border-[var(--nwfm-accent)] focus:outline-none"
                    >
                      {d?.streams.mounts.map((m) => (
                        <option key={m.mount} value={m.mount} className="bg-[#17191c]">
                          {m.codec.toUpperCase()} {m.bitrate}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <div className="mx-auto mt-16 grid max-w-6xl gap-12 px-5 md:mt-24 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <section
            aria-labelledby="up-next"
            className="nwfm-rise"
            style={{ animationDelay: "80ms" }}
          >
            <h2 id="up-next" className="flex items-center gap-3 text-2xl font-bold tracking-tight">
              <span className="h-5 w-1.5 rounded-full bg-[var(--nwfm-accent)]" aria-hidden />
              Coming up
            </h2>
            <ol className="mt-5 flex flex-col">
              {d?.next.map((n, i) => (
                <li
                  key={i}
                  className="-mx-3 flex items-baseline gap-4 rounded-lg border-b border-white/5 px-3 py-4 transition hover:bg-white/[0.04]"
                >
                  <span className="nwfm-display text-sm font-semibold tabular-nums text-white/25">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  {n.kind === "news" ? (
                    <span className="italic text-white/45">News</span>
                  ) : (
                    <span className="min-w-0">
                      <span className="font-medium">{n.title}</span>{" "}
                      <span className="text-white/40">— {n.artist}</span>
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </section>
          <section
            aria-labelledby="recent-played"
            className="nwfm-rise"
            style={{ animationDelay: "140ms" }}
          >
            <h2
              id="recent-played"
              className="flex items-center gap-3 text-2xl font-bold tracking-tight"
            >
              <span className="h-5 w-1.5 rounded-full bg-[var(--nwfm-accent)]" aria-hidden />
              Recently played
            </h2>
            <ul className="mt-5 grid grid-cols-2 gap-3">
              {history.data?.items.map((h, i) => (
                <li
                  key={i}
                  className="flex items-center gap-3 rounded-xl bg-white/[0.04] p-2.5 ring-1 ring-white/5 transition hover:bg-white/[0.07] hover:ring-white/15"
                >
                  <img
                    src={h.artworkUrl ?? "/api/media/0/artwork"}
                    alt=""
                    className="size-12 shrink-0 rounded-lg object-cover"
                    loading="lazy"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{h.title}</p>
                    <p className="truncate text-xs text-white/45">{h.artist}</p>
                    <p className="text-[11px] tabular-nums text-white/30">
                      {clock(Date.parse(h.startedAt), d?.station.timezone, false)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <section
          id="request"
          aria-labelledby="req-title"
          className="mx-auto mt-16 max-w-6xl px-5 md:mt-24"
        >
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,400px)]">
            <RequestForm mine={mine} setMine={setMine} />
            <YourRequests mine={mine} />
          </div>
        </section>
      </main>

      <footer className="mt-16 border-t border-white/5 md:mt-24">
        <div className="mx-auto flex max-w-6xl flex-col gap-5 px-5 py-10 md:flex-row md:items-center">
          <div className="nwfm-display flex items-center gap-2 text-lg font-bold tracking-tight">
            <span className="size-2.5 rounded-full bg-[var(--nwfm-accent)]" aria-hidden />
            {d?.station.name}
          </div>
          <nav className="flex gap-6 text-sm text-white/50 md:ml-auto">
            <Link to="/listen/schedule" className="transition hover:text-[var(--nwfm-accent)]">
              Schedule
            </Link>
            <Link to="/admin" className="transition hover:text-[var(--nwfm-accent)]">
              Studio sign-in
            </Link>
          </nav>
          <p className="text-xs text-white/30">
            © {new Date().getFullYear()} {d?.station.name}
          </p>
        </div>
      </footer>
    </div>
  );
}

function RequestForm({ mine, setMine }: { mine: number[]; setMine: (ids: number[]) => void }) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<{ id: number; artist: string; title: string } | null>(null);
  const [free, setFree] = useState({ artist: "", title: "" });
  const [dedication, setDedication] = useState("");
  const [message, setMessage] = useState("");
  const [name, setName] = useState("");
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const results = useQuery({
    queryKey: ["req-search", q],
    queryFn: () =>
      get<{ items: { id: number; artist: string; title: string }[] }>(
        `/api/public/search?q=${encodeURIComponent(q)}`,
      ),
    enabled: q.length >= 2 && !picked,
  });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSent(false);
    try {
      const body = picked
        ? { mediaId: picked.id }
        : { artist: free.artist || q, title: free.title };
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
      const ids = [...mine, r.request.id];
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
    <div className="nwfm-rise rounded-3xl bg-[#17191c] p-6 ring-1 ring-white/5 md:p-10">
      <h2 id="req-title" className="text-3xl font-bold tracking-tight md:text-4xl">
        Request a song
      </h2>
      <p className="mt-2 text-sm text-white/50">
        Search our library, add a dedication if you like. The studio reviews every request.
      </p>
      <form onSubmit={submit} className="mt-6 flex flex-col gap-3">
        {picked ? (
          <div className="flex items-center justify-between rounded-xl border border-[var(--nwfm-accent)]/60 bg-[var(--nwfm-accent)]/5 px-4 py-3">
            <span className="text-sm">
              {picked.artist} – {picked.title}
            </span>
            <button
              type="button"
              className="text-sm text-white/50 transition hover:text-white"
              onClick={() => setPicked(null)}
            >
              Change
            </button>
          </div>
        ) : (
          <div className="relative">
            <input
              className={field}
              placeholder="Search artist or title"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Search the library"
            />
            {results.data?.items.length ? (
              <ul className="absolute z-10 mt-1 max-h-64 w-full overflow-y-auto rounded-xl bg-[#1d2025] py-1 shadow-[0_20px_60px_-15px_rgba(0,0,0,0.8)] ring-1 ring-white/10">
                {results.data.items.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      className="w-full px-4 py-2.5 text-left text-sm transition hover:bg-white/5"
                      onClick={() => setPicked(r)}
                    >
                      {r.artist} – {r.title}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {q.length >= 2 && results.data?.items.length === 0 ? (
              <div className="mt-2 grid grid-cols-2 gap-2">
                <p className="col-span-2 text-sm text-white/45">
                  Not in the library? Send it anyway and the studio will look for it.
                </p>
                <input
                  className={field}
                  placeholder="Artist"
                  value={free.artist || q}
                  onChange={(e) => setFree({ ...free, artist: e.target.value })}
                  aria-label="Artist"
                />
                <input
                  className={field}
                  placeholder="Title"
                  value={free.title}
                  onChange={(e) => setFree({ ...free, title: e.target.value })}
                  aria-label="Title"
                  required
                />
              </div>
            ) : null}
          </div>
        )}
        <input
          className={field}
          placeholder="Dedication (optional)"
          value={dedication}
          onChange={(e) => setDedication(e.target.value)}
          maxLength={300}
          aria-label="Dedication"
        />
        <textarea
          className={`${field} h-20 py-2`}
          placeholder="Message to the studio (optional)"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          maxLength={500}
          aria-label="Message"
        />
        <input
          className={field}
          placeholder="Your name (optional)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          aria-label="Your name"
        />
        <input
          tabIndex={-1}
          autoComplete="off"
          className="hidden"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
          aria-hidden
        />
        {error ? (
          <p role="alert" className="rounded-xl bg-[#ff4d4f]/10 px-4 py-3 text-sm text-[#ff8a8b]">
            {error}
          </p>
        ) : null}
        {sent ? (
          <p
            role="status"
            className="rounded-xl bg-[var(--nwfm-accent)]/10 px-4 py-3 text-sm text-[var(--nwfm-accent)]"
          >
            Request sent — the studio will review it.
          </p>
        ) : null}
        <button
          type="submit"
          disabled={busy || (!picked && q.length < 2)}
          className="mt-1 inline-flex h-12 items-center justify-center gap-2 rounded-full bg-[var(--nwfm-accent)] px-6 text-sm font-bold uppercase tracking-wide text-black transition hover:brightness-110 active:scale-[0.98] disabled:opacity-40"
        >
          {busy ? "Sending…" : "Send request"}
          <ArrowRight className="size-4" aria-hidden />
        </button>
      </form>
    </div>
  );
}

const STATUS: Record<string, string> = {
  pending: "Waiting for the studio",
  approved: "Approved, coming up",
  played: "Played",
  rejected: "Not this time",
  expired: "Expired",
};

function YourRequests({ mine }: { mine: number[] }) {
  const statuses = useQuery({
    queryKey: ["req-status", mine],
    queryFn: () =>
      Promise.all(
        mine.map((id) =>
          get<{ request: { id: number; status: string; artist: string; title: string } }>(
            `/api/public/requests/${id}`,
          )
            .then((r) => r.request)
            .catch(() => null),
        ),
      ),
    enabled: mine.length > 0,
    refetchInterval: 30_000,
  });
  const rows = (statuses.data ?? []).filter(
    (r): r is { id: number; status: string; artist: string; title: string } => Boolean(r),
  );
  return (
    <aside
      aria-labelledby="mine-title"
      className="nwfm-rise self-start rounded-3xl bg-[#17191c] p-6 ring-1 ring-white/5 md:p-8"
      style={{ animationDelay: "80ms" }}
    >
      <h2 id="mine-title" className="text-xl font-bold tracking-tight">
        Your requests
      </h2>
      <p className="mt-1 text-xs text-white/40">Last 5, live from the studio.</p>
      {rows.length ? (
        <ul className="mt-4">
          {[...rows].reverse().map((r) => (
            <li
              key={r.id}
              className="flex items-center justify-between gap-3 border-b border-white/5 py-3 last:border-0"
            >
              <span className="truncate text-sm">
                {r.artist} – {r.title}
              </span>
              <span
                className={
                  r.status === "played" || r.status === "approved"
                    ? "shrink-0 rounded-full bg-[var(--nwfm-accent)] px-3 py-1 text-xs font-bold text-black"
                    : r.status === "pending"
                      ? "shrink-0 rounded-full border border-white/15 px-3 py-1 text-xs text-white/60"
                      : "shrink-0 rounded-full bg-white/5 px-3 py-1 text-xs text-white/35"
                }
              >
                {STATUS[r.status] ?? r.status}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-6 text-sm text-white/40">
          No requests yet. Send one and it shows up here with its live status.
        </p>
      )}
    </aside>
  );
}
