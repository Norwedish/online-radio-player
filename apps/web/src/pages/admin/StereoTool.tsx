/** Stereo Tool's own web interface, embedded inside the console shell. */
import { ExternalLink } from "lucide-react";
import { useStereoToolWebUi } from "../../hooks/stereotool";
import { useLive } from "../../hooks/live";
import { Empty, Spinner } from "../../components/ui";

export default function StereoTool() {
  const { loading, stereoToolEnabled, webUi, available } = useStereoToolWebUi();
  const running = useLive((s) => s.state?.stereotool.running ?? false);

  if (loading)
    return (
      <div className="p-4 md:p-6">
        <Spinner />
      </div>
    );
  if (!available || !webUi?.port)
    return (
      <div className="p-4 md:p-6">
        <Empty title="Stereo Tool web interface unavailable">
          {!stereoToolEnabled
            ? "Stereo Tool is off."
            : !webUi
              ? "The preset (.sts) has no web interface settings."
              : !webUi.enabled
                ? 'The web interface is off in the preset (.sts). Turn on "Enable web interface" and restart Stereo Tool.'
                : "No port is set in the preset (.sts)."}
        </Empty>
      </div>
    );

  // Stereo Tool serves plain HTTP on the playout host; the browser connects to it directly.
  const url = `http://${window.location.hostname}:${webUi.port}/`;
  const https = window.location.protocol === "https:";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2 text-sm">
        <span className="font-display text-base font-semibold">Stereo Tool</span>
        <span className="text-muted tnum">port {webUi.port}</span>
        {!running ? <span className="text-clip">Stereo Tool is not running</span> : null}
        {webUi.whitelist ? (
          <span className="hidden text-faint md:inline">whitelist {webUi.whitelist}</span>
        ) : null}
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="ml-auto inline-flex items-center gap-1.5 text-muted hover:text-legend"
        >
          Open in new tab <ExternalLink className="size-3.5" aria-hidden />
        </a>
      </div>
      {https ? (
        <p className="border-b border-line bg-tally/10 px-4 py-2 text-sm">
          The console runs over HTTPS and Stereo Tool's web interface over HTTP, so the browser
          blocks it inside this page. Use “Open in new tab”.
        </p>
      ) : null}
      <iframe
        title="Stereo Tool web interface"
        src={url}
        className="min-h-0 w-full flex-1 bg-white"
      />
    </div>
  );
}
