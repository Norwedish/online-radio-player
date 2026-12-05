/** Stereo Tool's own web interface, embedded inside the console shell. */
import { ExternalLink } from "lucide-react";
import { useStereoToolWebUi } from "../../hooks/stereotool";
import { useLive } from "../../hooks/live";
import { Empty, Spinner } from "../../components/ui";

/**
 * The API proxies this to Stereo Tool's web server on the playout host (127.0.0.1:<port>),
 * on the console's own origin: works over HTTPS and stays behind the console login.
 */
const PROXY_URL = "/stereotool/";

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

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2 text-sm">
        <span className="font-display text-base font-semibold">Stereo Tool</span>
        <span className="text-muted tnum">port {webUi.port}</span>
        {!running ? <span className="text-clip">Stereo Tool is not running</span> : null}
        <a
          href={PROXY_URL}
          target="_blank"
          rel="noreferrer"
          className="ml-auto inline-flex items-center gap-1.5 text-muted hover:text-legend"
        >
          Open in new tab <ExternalLink className="size-3.5" aria-hidden />
        </a>
      </div>
      {webUi.loopbackAllowed === false ? (
        <p className="border-b border-line bg-tally/10 px-4 py-2 text-sm">
          The preset's whitelist (<code>{webUi.whitelist}</code>) does not include{" "}
          <code>127.0.0.1</code>. The console reaches Stereo Tool from there, so add it to the
          whitelist (for example <code>{webUi.whitelist}, 127.0.0.1</code>).
        </p>
      ) : null}
      <iframe
        title="Stereo Tool web interface"
        src={PROXY_URL}
        className="min-h-0 w-full flex-1 bg-white"
      />
    </div>
  );
}
