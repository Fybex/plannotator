/**
 * What New message's To offers from Orca (inbox-orca-places.ts) against the Orca stand-in (tests/helpers/fake-orca.ts),
 * and the compose route that lists and sends to it (inbox-compose.ts). What can regress: a bot's Home chat missing from
 * To while its Claude sleeps (the Inbox keeps polling sessions in memory only, so after 30 s, or a restart, it was
 * gone); a Home offered that nothing could take a message for (no session ever named it, Orca closed it); a Send to a
 * sleeping Home refused as "not live"; any other dead session let through; To waiting on Orca; Orca's repositories and
 * the bots' folders not offered to start in, or offered twice. No Inbox server, no real Orca, no agent.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxComposeLaunch, InboxComposeProject } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { makeFakeOrca, type FakeOrcaState } from "../../tests/helpers/fake-orca";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxCompose } from "./inbox-compose";
import { createInboxOrcaPlaces, ORCA_PLACES_FRESH_MS, orcaBotFolders, orcaBotsOf, orcaHomeChatOf, orcaReposOf } from "./inbox-orca-places";
import { createInboxLiveSessions } from "./inbox-sessions";

const HOME_CHAT = "3540ecf3-47c3-4876-b825-81bf5d6b3595";
const LONELY_CHAT = "9c1d2e3f-4a5b-4c6d-8e7f-a0b1c2d3e4f5";
const SESSION = "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
/** Asks again until `read` gives something (a background read of the stand-in takes a few process starts). */
async function until<T>(read: () => T[], ms = 5_000): Promise<T[]> {
  const end = Date.now() + ms;
  for (;;) {
    const got = read();
    if (got.length > 0 || Date.now() > end) return got;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function world(orca: Partial<FakeOrcaState> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-orca-places-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  // Each bot's folder, as Orca keeps it: its bot.json says which bot (the stand-in's ids are "bot-<name>").
  for (const [folder, name] of [["review-bot", "Review bot"], ["build-bot", "Build bot"]] as const) {
    mkdirSync(join(home, ".orca", "bots", folder), { recursive: true });
    writeFileSync(join(home, ".orca", "bots", folder, "bot.json"), JSON.stringify({ id: `bot-${name}`, name }));
  }
  // A folder there with no bot.json is no bot's.
  mkdirSync(join(home, ".orca", "bots", "stray"), { recursive: true });
  const repo = join(home, "code", "harbor-api");
  mkdirSync(repo, { recursive: true });
  const fake = makeFakeOrca(root, { running: true, repos: [{ id: "r1", displayName: "harbor-api", path: repo }], bots: [{ name: "Review bot", home: HOME_CHAT }, { name: "Build bot", home: LONELY_CHAT }], ...orca }, "orca-ide");
  const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { PATH: `${fake.binDir}:/usr/bin:/bin`, HOME: home } });
  const clock = { ahead: 0 };
  const places = createInboxOrcaPlaces({ environment, sessionsOf: (chat) => (chat === HOME_CHAT ? [SESSION] : []), now: () => Date.now() + clock.ahead });
  return { root, home, repo, fake, places, clock };
}

describe("reading Orca's answers", () => {
  test("bot names, the Home chat (not a closed one), and repositories; anything else reads as none", () => {
    expect(orcaBotsOf({ bots: [{ name: "Review bot", id: "b1" }, { name: " " }, { name: "Review bot" }, {}, { name: "Notes bot" }] })).toEqual([{ name: "Review bot", id: "b1" }, { name: "Notes bot", id: null }]);
    expect(orcaBotsOf({ nope: 1 })).toEqual([]);
    expect(orcaBotFolders("/nowhere/at/all")).toEqual([]);
    expect(orcaHomeChatOf({ chats: [{ id: LONELY_CHAT, home: false }, { id: HOME_CHAT, home: true }] })).toEqual({ chat: HOME_CHAT, at: null });
    expect(orcaHomeChatOf({ chats: [{ id: HOME_CHAT, home: true, lastActivityAt: 1797624031502 }] })).toEqual({ chat: HOME_CHAT, at: "2026-12-18T20:00:31.502Z" });
    expect(orcaHomeChatOf({ chats: [{ id: HOME_CHAT, home: true, closed: true }] })).toBeNull();
    expect(orcaHomeChatOf({ chats: [{ id: "not an id", home: true }] })).toBeNull();
    expect(orcaReposOf({ repos: [{ displayName: "api", path: "/x/api" }, { path: "relative" }, { path: "/x/web" }] })).toEqual([{ name: "api", root: "/x/api" }, { name: "web", root: "/x/web" }]);
  });
});

describe("the places", () => {
  test("the first read waits for nothing; then each bot's Home with a known session, and the folders, deduped", async () => {
    const { places, home, repo } = world();
    expect(places.homes()).toEqual([]);
    expect(places.folders()).toEqual([]);
    // Build bot's Home chat was never named by a session here: nothing could take a message for it.
    expect(await until(places.homes)).toEqual([{ bot: "Review bot", chat: HOME_CHAT, session: SESSION, root: join(home, ".orca", "bots", "review-bot"), at: null }]);
    // The bots' folders by their bots' names, then Orca's repositories.
    expect(await until(places.folders)).toEqual([
      { name: "Build bot", root: join(home, ".orca", "bots", "build-bot") },
      { name: "Review bot", root: join(home, ".orca", "bots", "review-bot") },
      { name: "harbor-api", root: repo },
    ]);
  });

  test("Orca's word stands a minute, then is read again in the background", async () => {
    const { places, fake, clock } = world();
    await until(places.homes);
    const asked = () => fake.calls().filter((c) => c.argv[0] === "bot" && c.argv[1] === "list").length;
    places.homes();
    await settle();
    expect(asked()).toBe(1);
    clock.ahead = ORCA_PLACES_FRESH_MS + 1;
    places.homes();
    await settle();
    expect(asked()).toBe(2);
  });

  test("a busy bot's long list of chats (past 64 KB) still gives its Home", async () => {
    const { places } = world({ bots: [{ name: "Review bot", home: HOME_CHAT, others: 300 }] });
    expect((await until(places.homes)).map((h) => h.bot)).toEqual(["Review bot"]);
  });

  test("a closed Home, an Orca with no bots, and Orca closed add nothing", async () => {
    const closed = world({ bots: [{ name: "Review bot", home: HOME_CHAT, homeClosed: true }] });
    closed.places.homes();
    await settle();
    expect(closed.places.homes()).toEqual([]);

    const older = world({ bots: undefined });
    older.places.homes();
    expect((await until(older.places.folders)).map((f) => f.name)).toContain("harbor-api");
    await settle();
    expect(older.places.homes()).toEqual([]);

    const off = world({ running: false });
    off.places.homes();
    await settle();
    expect(off.places.homes()).toEqual([]);
  });
});

describe("New message: a sleeping bot Home in To, a Send to it, and Orca's folders in Start new", () => {
  function compose(homes: { bot: string; session: string; root: string | null }[], launch?: InboxComposeLaunch) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-orca-homes-")));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const store = InboxStore.open(join(root, "data"));
    const botHome = join(root, "bots", "review-bot");
    mkdirSync(botHome, { recursive: true });
    const project = store.ensureProject({ name: "review-bot", root: botHome });
    // The Home's session wrote here once: where it works.
    store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: SESSION, name: "Claude Code" }, subject: "Review done", body: "Approved." });
    const live = createInboxLiveSessions({ store, serverSession: "srv" });
    const c = createInboxCompose({
      store,
      serverSession: "srv",
      live,
      orcaHomes: () => homes,
      orcaFolders: () => [{ name: "review-bot", root: botHome }, { name: "harbor-api", root: join(root, "harbor-api") }],
      ...(launch ? { launch: { composeBlock: async () => launch, enabled: () => true } as never } : {}),
      resolveProject: async (path: string) => store.ensureProject({ name: "x", root: path }),
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      json: (body, status = 200) => Response.json(body, { status }),
    });
    const read = async (homes = true) => {
      const url = new URL(`http://127.0.0.1:4000/api/inbox/sessions${homes ? "?orca_homes=1" : ""}`);
      const res = await c.route(new Request(url, { headers: { host: "127.0.0.1:4000" } }), url, true, null);
      return (await res!.json()) as { projects: InboxComposeProject[]; launch?: InboxComposeLaunch };
    };
    const send = async (session: string) => {
      const url = new URL("http://127.0.0.1:4000/api/inbox/messages");
      const req = new Request(url, { method: "POST", headers: { host: "127.0.0.1:4000", "content-type": "application/json" }, body: JSON.stringify({ serverSession: "srv", body: "Look at !42 next.", to: { host: "claude-code", session }, idempotency_key: `k-${session}` }) });
      try {
        const res = await c.route(req, url, true, null);
        return { status: res!.status, body: (await res!.json()) as Record<string, unknown> };
      } catch (error) {
        return { status: 0, body: { code: (error as { code?: string }).code } };
      }
    };
    return { read, send, store, project, botHome, model: () => c.sessionsModel() };
  }

  test("a sleeping Home is listed by its bot's name, asleep, in its project", async () => {
    const { read, botHome } = compose([{ bot: "Review bot", session: SESSION, root: null, at: "2026-12-18T20:00:31.502Z" }]);
    const { projects } = await read();
    expect(projects).toHaveLength(1);
    expect(projects[0]!.project.root).toBe(botHome);
    expect(projects[0]!.sessions[0]).toMatchObject({ session: SESSION, host: "claude-code", label: "Review bot", orca_bot: "Review bot", sleeping: true, busy: null, started_at: "2026-12-18T20:00:31.502Z" });
  });

  test("a Home is listed in its bot's folder, where it wrote last or not; with neither it is left out", async () => {
    const elsewhere = compose([{ bot: "Notes bot", session: SESSION, root: "/Users/me/.orca/bots/notes-bot", at: null }]);
    // Not a project yet: the group goes by the bot's name, not its folder's.
    expect((await elsewhere.read()).projects.map((g) => [g.project.root, g.project.name, g.sessions[0]!.orca_bot])).toEqual([["/Users/me/.orca/bots/notes-bot", "Notes bot", "Notes bot"]]);
    const nowhere = compose([{ bot: "Researcher", session: "7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d", root: null, at: null }]);
    expect((await nowhere.read()).projects).toEqual([]);
  });

  test("only New message's To gets sleeping Homes: a coordinator's or the assistant's list of sessions does not", async () => {
    const { model, read } = compose([{ bot: "Review bot", session: SESSION, root: null, at: null }]);
    expect(model()).toEqual([]);
    // The same route read by any other view (the Board, a coordinator's agent menu, the palette) asks without orca_homes.
    expect((await read(false)).projects).toEqual([]);
    expect((await read()).projects).toHaveLength(1);
  });

  test("no Home (Orca closed it, or never had one): a Send to that session is refused", async () => {
    const { send } = compose([]);
    expect((await send(SESSION)).body.code).toBe("session_not_live");
  });

  test("a Send to a sleeping Home writes the thread to its session; any other dead session is still refused", async () => {
    const { send, store } = compose([{ bot: "Review bot", session: SESSION, root: null, at: null }]);
    const sent = await send(SESSION);
    expect(sent.status).toBe(200);
    const message = store.message((sent.body.message as { id: string }).id)!;
    expect(message.to).toEqual({ host: "claude-code", session: SESSION });
    expect((await send("7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d")).body.code).toBe("session_not_live");
  });

  test("Start new gets Orca's folders that are not projects yet", async () => {
    const launch = { agents: [{ agent: "claude-code", name: "Claude Code" }], projects: [] } as unknown as InboxComposeLaunch;
    const c = compose([], launch);
    launch.projects.push({ id: c.project.id, name: "review-bot", root: c.botHome, exists: true });
    const { launch: got } = await c.read();
    expect(got?.orca_folders?.map((f) => f.name)).toEqual(["harbor-api"]);
  });
});
