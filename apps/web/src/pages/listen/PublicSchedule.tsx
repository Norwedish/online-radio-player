/**
 * Public schedule in the NWFM look: yesterday, today and tomorrow, hour by
 * hour in station time, with the published tracks per hour. The floating mini
 * player keeps the stream in reach here (it keeps playing across pages).
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Mic, Radio } from "lucide-react";
import { get } from "../../lib/api";
import { hourLabel } from "../../lib/format";
import { PublicShell, SiteHeader, Waveform } from "./nwfm";

interface PublicHour {
  hour: number;
  title: string;
  live: boolean;
  current: boolean;
  tracks: { at: number; artist: string | null; title: string | null }[];
}

export default function PublicSchedule() {
  return (
    <PublicShell mini>
      <ScheduleBody />
    </PublicShell>
  );
}

function ScheduleBody() {
  const [offset, setOffset] = useState(0);
  const today = useQuery({
    queryKey: ["pub-sched-today"],
    queryFn: () => get<{ date: string }>("/api/public/schedule"),
  });
  const date = today.data
    ? new Date(Date.parse(`${today.data.date}T12:00:00Z`) + offset * 86_400_000)
        .toISOString()
        .slice(0, 10)
    : undefined;
  const sched = useQuery({
    queryKey: ["pub-sched", date],
    queryFn: () =>
      get<{ date: string; timezone: string; hours: PublicHour[] }>(
        `/api/public/schedule?date=${date}`,
      ),
    enabled: Boolean(date),
  });
  const [open, setOpen] = useState<number | null>(null);
  const label = (o: number) => (o === 0 ? "Today" : o === 1 ? "Tomorrow" : "Yesterday");
  const longDate = date
    ? new Intl.DateTimeFormat("en-GB", {
        weekday: "long",
        day: "numeric",
        month: "long",
        timeZone: "UTC",
      }).format(Date.parse(`${date}T12:00:00Z`))
    : "";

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
        <div className="flex flex-col gap-6 px-5 py-8 md:flex-row md:items-end md:px-10 md:py-10">
          <div>
            <p className="nwfm-cond text-sm font-semibold uppercase tracking-[0.14em] text-[var(--nwfm-accent)]">
              {longDate || " "}
            </p>
            <h1 className="nwfm-display mt-2 text-[clamp(2.6rem,6vw,4.5rem)] font-bold leading-none tracking-[-0.02em]">
              Schedule
            </h1>
            <p className="mt-3 max-w-xl text-[15px] text-white/60">
              News on the hour and half hour. Times in {sched.data?.timezone ?? "station time"}.
            </p>
          </div>
          <div
            className="flex gap-1 self-start rounded-full bg-black/30 p-1 ring-1 ring-white/10 md:ml-auto md:self-end"
            role="tablist"
            aria-label="Day"
          >
            {[-1, 0, 1].map((o) => (
              <button
                key={o}
                type="button"
                role="tab"
                aria-selected={offset === o}
                onClick={() => {
                  setOffset(o);
                  setOpen(null);
                }}
                className={`nwfm-cond rounded-full px-5 py-2 text-[15px] font-bold uppercase tracking-wide transition ${
                  offset === o
                    ? "bg-[var(--nwfm-accent)] text-[#101113]"
                    : "text-white/60 hover:text-white"
                }`}
              >
                {label(o)}
              </button>
            ))}
          </div>
        </div>
      </section>

      <section
        aria-label={`${label(offset)}'s hours`}
        className="nwfm-card rounded-[22px] p-2 md:p-3"
      >
        {sched.isLoading || today.isLoading ? (
          <p className="px-5 py-10 text-sm text-white/50">Loading the schedule…</p>
        ) : (
          <ol className="flex flex-col">
            {sched.data?.hours.map((h) => {
              const expanded = open === h.hour;
              return (
                <li
                  key={h.hour}
                  className={`rounded-2xl transition ${
                    h.current
                      ? "bg-[var(--nwfm-accent)]/[0.07] ring-1 ring-[var(--nwfm-accent)]/25"
                      : ""
                  }`}
                >
                  <button
                    type="button"
                    className="group flex w-full items-center gap-4 rounded-2xl px-3 py-3.5 text-left transition hover:bg-white/[0.035] md:gap-6 md:px-5"
                    onClick={() => setOpen(expanded ? null : h.hour)}
                    aria-expanded={expanded}
                  >
                    <span
                      className={`nwfm-display w-16 text-2xl font-bold tabular-nums md:w-20 md:text-[1.75rem] ${
                        h.current ? "text-[var(--nwfm-accent)]" : "text-white/85"
                      }`}
                    >
                      {hourLabel(h.hour)}
                    </span>
                    <span className="flex min-w-0 flex-1 items-center gap-3">
                      {h.live ? (
                        <Mic className="size-4 shrink-0 text-[var(--nwfm-accent)]" aria-hidden />
                      ) : (
                        <Radio className="size-4 shrink-0 text-white/30" aria-hidden />
                      )}
                      <span className="truncate text-base font-medium md:text-lg">
                        {h.title || "Music"}
                      </span>
                    </span>
                    {h.live ? (
                      <span className="nwfm-cond rounded-full bg-[var(--nwfm-accent)] px-3 py-0.5 text-[13px] font-bold uppercase tracking-wide text-[#101113]">
                        Live
                      </span>
                    ) : null}
                    {h.current ? (
                      <span className="nwfm-cond hidden items-center gap-2 text-[13px] font-bold uppercase tracking-wide text-[var(--nwfm-accent)] sm:flex">
                        <span className="nwfm-live-dot size-2 rounded-full bg-[var(--nwfm-accent)]" />
                        On air
                      </span>
                    ) : null}
                    <ChevronDown
                      className={`size-5 shrink-0 text-white/40 transition group-hover:text-white ${expanded ? "rotate-180" : ""}`}
                      aria-hidden
                    />
                  </button>
                  {expanded ? (
                    <ul className="nwfm-drop grid gap-x-8 pb-4 pl-[5.75rem] pr-5 text-sm md:grid-cols-2 md:pl-[7.75rem]">
                      {h.tracks.length ? (
                        h.tracks.map((t, i) => (
                          <li
                            key={i}
                            className="flex items-baseline gap-3 border-b border-white/[0.05] py-2"
                          >
                            <span className="w-10 shrink-0 text-xs tabular-nums text-white/35">
                              :{String(Math.floor(t.at / 60)).padStart(2, "0")}
                            </span>
                            <span className="min-w-0 truncate">
                              <span className="font-medium">{t.artist}</span>
                              <span className="text-white/55"> – {t.title}</span>
                            </span>
                          </li>
                        ))
                      ) : (
                        <li className="py-2 text-white/50">
                          The playlist for this hour isn't published yet.
                        </li>
                      )}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </main>
  );
}
