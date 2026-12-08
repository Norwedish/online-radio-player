/**
 * Critical flows end to end (PLAN §9.3): login + RBAC, playout control,
 * schedule override persistence, media tag edit, listener request →
 * moderation, events, live studio with a fake microphone, public player.
 */
import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "demo-password-123";

type Cookie = Parameters<ReturnType<Page["context"]>["addCookies"]>[0][number];

/**
 * Login is rate-limited to 10/min per IP and the serial suite would otherwise
 * fire ~10 logins in the first seconds on a fast CI runner. Cache each user's
 * session cookies and replay them; fall back to a real login when a session
 * was revoked in the meantime (e.g. the roles test signs dj out).
 */
const sessionCache = new Map<string, Cookie[]>();

async function login(page: Page, username: string): Promise<void> {
  const cached = sessionCache.get(username);
  if (cached) {
    await page.context().addCookies(cached);
    // Probe the session for real: the app renders the sign-in form without a
    // URL change, so a URL check cannot tell. Revoked sessions (the roles
    // test signs dj out) fall through to a real login.
    const me = await page.request.get("/api/auth/me");
    if (me.ok()) {
      await page.goto("/admin");
      return;
    }
    sessionCache.delete(username);
  }
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/admin");
  sessionCache.set(username, await page.context().cookies());
}

test.describe.configure({ mode: "serial" });

test("unauthenticated admin redirects to login, wrong password is refused", async ({ page }) => {
  await page.goto("/admin/studio");
  await expect(page).toHaveURL(/\/login\?next=%2Fadmin%2Fstudio/);
  await page.getByLabel("Username or email").fill("admin");
  await page.getByLabel("Password").fill("not-the-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("invalid username or password");
});

test("roles: DJ sees no Users/Settings, admin does", async ({ page }) => {
  await login(page, "dj");
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav.getByRole("link", { name: "Studio" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Users" })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "Settings" })).toHaveCount(0);
  await page.getByRole("button", { name: "Sign out" }).click();
  await login(page, "admin");
  await expect(
    page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Users" }),
  ).toBeVisible();
});

test("studio automation: skip changes the track, pause/resume and the queue survive a refresh", async ({
  page,
}) => {
  await login(page, "operator");
  // The old console URL redirects to the studio.
  await page.goto("/admin/playout");
  await expect(page).toHaveURL(/\/admin\/studio$/);
  const automation = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Auto DJ", exact: true }) });
  const title = automation.locator("p.font-display").first();
  await expect(title).not.toHaveText("");
  const before = await title.textContent();
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(title).not.toHaveText(before ?? "", { timeout: 10_000 });
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByText("paused", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("paused", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(page.getByText("paused", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/locked/).first()).toBeVisible();
  // Every queue row shows the planned and the estimated start, both HH:MM:SS.
  // The header and the rows are rebuilt when the queue changes (skip), so wait
  // for a row to be attached before checking it.
  const queue = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Queue", exact: true }) });
  const firstRow = queue.locator("li").first();
  await expect(firstRow).toBeAttached();
  await expect(queue.getByText("Est.", { exact: true })).toBeVisible();
  await expect(firstRow).toContainText(/\d{2}:\d{2}:\d{2}/);
});

test("studio players: playing A takes over from automation, hand back resumes it", async ({
  page,
}) => {
  await login(page, "operator");
  await page.goto("/admin/studio");
  const a = page.getByRole("region", { name: "Player A" });
  // "Load" opens the library drawer at the bottom of the screen with the search focused.
  await a.getByRole("button", { name: "Load", exact: true }).click();
  const library = page.getByRole("region", { name: "Library" });
  await expect(library.getByLabel("Search the library")).toBeFocused();
  await library.getByLabel("Search the library").fill("Coastline");
  // The drawer debounces typing by 250 ms. Wait until the filtered list has
  // rendered before clicking or dragging a row: a row re-rendered mid-drag
  // silently cancels the drag, which made this test flaky in CI.
  const track = library.getByRole("listitem").filter({ hasText: "Coastline" }).first();
  await expect(track).toBeVisible();
  await track.getByRole("button", { name: /into player A$/ }).click();
  await expect(a.getByText("Cued", { exact: true })).toBeVisible();
  // Drag-and-drop from the drawer onto player B. The drag can be silently
  // cancelled by a list re-render, so retry the drop until the cue sticks.
  const b = page.getByRole("region", { name: "Player B" });
  await expect(async () => {
    await track.dragTo(b);
    await expect(b.getByText("Cued", { exact: true })).toBeVisible();
  }).toPass({ timeout: 15_000 });
  // …and onto pre-listen.
  const prelisten = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Pre-listen" }) });
  await track.dragTo(prelisten);
  await expect(prelisten).toContainText("Coastline");
  // Closed, only the tab button remains (the drawer would cover the decks on this screen).
  await library.getByRole("button", { name: "Close the library" }).click();
  await expect(library).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Library", exact: true })).toBeVisible();
  await a.getByRole("button", { name: "Play player A" }).click();
  await expect(page.getByText("MANUAL", { exact: true })).toBeVisible();
  await expect(a.getByText("On air", { exact: true })).toBeVisible();
  // The remaining-time counter runs.
  const remaining = a.getByLabel("Player A remaining");
  const first = await remaining.textContent();
  await expect(remaining).not.toHaveText(first ?? "", { timeout: 5_000 });
  await page.getByRole("button", { name: "Hand back to Auto DJ" }).click();
  await expect(page.getByText("AUTO DJ", { exact: true })).toBeVisible();
  await expect(a.getByText("Cued", { exact: true })).toBeVisible({ timeout: 10_000 });
  // The tab opens the drawer again.
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(page.getByRole("region", { name: "Library" })).toBeVisible();
});

test("schedule: editing hour 14 persists after reload", async ({ page }) => {
  await login(page, "operator");
  await page.goto("/admin/schedule");
  const row = page.locator("tr", { hasText: "14:00" });
  await row.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Public programme name").fill("Afternoon Drive");
  await page.getByRole("button", { name: "Save hour" }).click();
  await expect(page.getByText("Saved 14:00")).toBeVisible();
  await page.reload();
  await expect(page.locator("tr", { hasText: "14:00" })).toContainText("Afternoon Drive");
  await page.goto("/listen/schedule");
  await expect(page.getByText("Afternoon Drive")).toBeVisible();
});

test("media: search and edit tags", async ({ page }) => {
  await login(page, "operator");
  await page.goto("/admin/media");
  await page.getByLabel("Search media").fill("Evergreen");
  await page.getByLabel("Search media").fill("Signal");
  const firstRow = page.locator("tbody tr").first();
  await firstRow.click();
  const album = page.getByLabel("Album");
  await album.fill("E2E Edition");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.reload();
  await page.getByLabel("Search media").fill("E2E Edition");
  await expect(page.locator("tbody tr")).toHaveCount(1);
});

test("media: cue transport marks points and respects the cue points", async ({ page }) => {
  // Auto cue detection is a background job (5 tracks / 20 s), so on a fresh
  // CI database most tracks are still unmeasured. Ask the API to analyze a
  // few candidates on demand until one has detected cue points.
  test.setTimeout(120_000);
  await login(page, "operator");
  await page.goto("/admin/media");
  // The test pins the track it opens to manual, so it cannot always take the
  // first row: pick one that still has automatic cue points.
  const autoTitle = await page.evaluate(async () => {
    type Item = {
      id: number;
      title: string;
      cue_source?: string;
      autocue_json?: string | null;
    };
    const list = async (): Promise<Item[]> => {
      const res = await fetch("/api/media?limit=500&sort=artist");
      return ((await res.json()).items ?? []) as Item[];
    };
    const unique = (items: Item[]): Map<string, number> => {
      const counts = new Map<string, number>();
      for (const m of items) counts.set(m.title, (counts.get(m.title) ?? 0) + 1);
      return counts;
    };
    const found = async (): Promise<Item | null> => {
      const items = await list();
      const counts = unique(items);
      // A unique title keeps the search unambiguous after earlier runs pinned
      // other copies to manual.
      return (
        items.find(
          (x) => x.cue_source !== "manual" && x.autocue_json && counts.get(x.title) === 1,
        ) ?? null
      );
    };
    const deadline = Date.now() + 90_000;
    let m = await found();
    while (!m && Date.now() < deadline) {
      const items = await list();
      const counts = unique(items);
      const candidates = items
        .filter((x) => x.cue_source !== "manual" && !x.autocue_json && counts.get(x.title) === 1)
        .slice(0, 3);
      for (const c of candidates) {
        await fetch(`/api/media/${c.id}/analyze`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
      }
      await new Promise((r) => setTimeout(r, 1_500));
      m = await found();
    }
    return m ? { id: m.id, title: m.title } : null;
  });
  expect(autoTitle).toBeTruthy();
  const autoTitleStr = autoTitle!.title;
  await page.getByLabel("Search media").fill(autoTitleStr);
  // The search is debounced: wait for the filtered list before clicking.
  await expect(page.locator("tbody tr").first()).toContainText(autoTitleStr);
  await page.locator("tbody tr").first().click();
  // The track starts with automatic cue points: the transport is there, the
  // waveform editor is locked until the points are pinned as manual.
  await expect(page.getByRole("button", { name: "Set cue points manually" })).toBeVisible();
  const waveform = page.getByLabel(/Waveform cue editor/);
  await expect(waveform).toBeVisible();
  await page.getByRole("button", { name: "Set cue points manually" }).click();
  await expect(page.getByText("Manual cue points", { exact: true })).toBeVisible();
  // Play: the transport shows the pause icon and the time runs.
  await page.getByRole("button", { name: "Play preview" }).click();
  await expect(page.getByRole("button", { name: "Pause preview" })).toBeVisible();
  const clock = page.locator("span.tnum", { hasText: "/" }).first();
  await expect(clock).not.toHaveText(/0:00 \//, { timeout: 10_000 });
  // Mark the intro end from the playhead (crosshair on the field).
  await page.getByRole("button", { name: "Set Intro end (s) from preview position" }).click();
  await expect(page.getByRole("textbox", { name: "Intro end (s)" })).not.toHaveValue("");
  // Respect cue on: stop rewinds to the cue in point and the playhead stays put.
  await page.getByRole("switch", { name: "Respect cue" }).click();
  await page.getByRole("button", { name: "Stop and rewind to cue in" }).click();
  await expect(page.getByRole("button", { name: "Play preview" })).toBeVisible();
  const paused = await clock.textContent();
  await page.waitForTimeout(400);
  await expect(clock).toHaveText(paused ?? "");
  // Restore the track to automatic so the test can run again on persisted data.
  await page.evaluate(async (id: number) => {
    await fetch(`/api/media/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cue_source: "auto" }),
    });
  }, autoTitle!.id);
});

test("listener request → moderation → approved", async ({ page, browser }) => {
  const listener = await browser.newPage();
  await listener.goto("/listen");
  await listener.getByLabel("Search the library").fill("Coastline");
  await listener.getByRole("listitem").getByRole("button").first().click();
  await listener.getByLabel("Dedication").fill("for the E2E team");
  await listener.getByRole("button", { name: "Send request" }).click();
  await expect(listener.getByText("Waiting for the studio")).toBeVisible();
  await login(page, "dj");
  await page.goto("/admin/requests");
  const req = page.locator("li", { hasText: "for the E2E team" });
  await expect(req).toBeVisible();
  await req.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Approved for the next hour")).toBeVisible();
  await listener.reload();
  await expect(listener.getByText("Approved, coming up")).toBeVisible({ timeout: 35_000 });
  await listener.close();
});

test("events: create and start a stinger event", async ({ page }) => {
  await login(page, "operator");
  await page.goto("/admin/events");
  await page.getByRole("button", { name: "New event" }).click();
  await page.getByLabel("Title").fill("E2E sting");
  await page.getByLabel("Type").selectOption("stinger");
  await page.getByLabel("Playlist").selectOption({ label: "Jingles" });
  await page.getByRole("button", { name: "Schedule event" }).click();
  const row = page.locator("tr", { hasText: "E2E sting" });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Start now" }).click();
  await expect(row).toContainText("active");
});

test("live studio: fake mic goes live, ducks, and ends", async ({ page }) => {
  await login(page, "dj");
  await page.goto("/admin/studio");
  await page.getByRole("button", { name: "Enable microphone" }).click();
  await page.getByRole("button", { name: "Go live" }).click();
  await expect(page.getByText(/On air \d/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Live mic", { exact: true }).first()).toBeVisible();
  // The browser uplink really reaches the worker and audio flows.
  await expect(page.getByText(/Uplink connected · sent (0\.[1-9]|[1-9])/)).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "End live" }).click();
  await expect(page.getByRole("button", { name: "Go live" })).toBeVisible({ timeout: 15_000 });
});

test("public listen page plays the stream", async ({ page }) => {
  await page.goto("/listen");
  // The demo stack only starts Icecast when the binary exists (Linux CI).
  // Without it there is no stream source at all (/stream/* 500s), so the
  // audio assertion is meaningless — skip instead of failing on the env.
  const ready = (await (await page.request.get("/api/ready")).json()) as {
    checks?: { icecast?: { ok?: boolean } };
  };
  test.skip(
    !ready.checks?.icecast?.ok,
    "no Icecast on this machine — demo stack has no stream source",
  );
  await page.getByRole("button", { name: "Play live" }).click();
  await expect
    .poll(async () => page.evaluate(() => document.querySelector("audio")?.currentTime ?? 0), {
      timeout: 20_000,
    })
    .toBeGreaterThan(0.5);
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
});
