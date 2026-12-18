/**
 * What New message's To offers from Orca (orca.dev) beside the sessions that poll this Inbox, read through Orca's
 * public CLI only and never waited for: each read answers Orca's last word and asks again in the background once that
 * word is `ORCA_PLACES_FRESH_MS` old.
 *
 *  - **Bot Homes.** `orca bot list --json` names the bots; `orca bot chats --bot <name> --json` marks each one's Home
 *    chat (`home: true`, not `closed`: a chat Orca has open). To lists that chat by its bot's name, the session it
 *    last was being the one the Orca wake knows for it (`sessionsOf`, inbox-orca-chat-wake.ts), in the bot's own
 *    folder. A Home chat no session of this Inbox ever named is left out: nothing could take a message for it.
 *  - **Folders to start in.** The bots' own folders (`~/.orca/bots/<folder>/bot.json`, where Orca keeps a bot: its
 *    `id` and `name`), named by their bot, and `orca repo list --json` (each repository Orca has): "Start new" offers
 *    each one that is not a project yet as a folder start, as "Another folder…" would.
 *
 * No `orca`, Orca closed, an older Orca without `bot` or `repo`, or an answer of another shape: nothing is added, and
 * To is what it was.
 */

import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseInboxOrcaChat } from "@plannotator/shared/inbox/connection";
import type { AgentEnvironment } from "./inbox-agents";
import { orcaAnswerOf, orcaChildEnv, orcaFor } from "./inbox-launch-orca";

/** How long Orca's word stands before New message's next read asks again. */
export const ORCA_PLACES_FRESH_MS = 60_000;
const READ_TIMEOUT_MS = 10_000;
/** What is kept of an answer: a busy bot's `bot chats` lists every chat with its last words (70 KB for 118 chats seen). */
const READ_OUTPUT_CAP = 4 * 1024 * 1024;
/** The most bots read (each is one `orca bot chats`), and the most folders offered. */
const BOTS_MAX = 40;
const FOLDERS_MAX = 200;

/** An Orca bot's Home chat, as New message's To offers it. */
export interface OrcaBotHome {
  /** The bot's name, as Orca shows it ("MR reviewer"). */
  bot: string;
  chat: string;
  /** The Claude Code session that chat last was. */
  session: string;
  /** The bot's folder (`~/.orca/bots/<folder>`), where its Home chat works; null when it has none here. */
  root: string | null;
  /** When Orca last saw the chat do something (`lastActivityAt`), ISO; null when it did not say. */
  at: string | null;
}

/** A folder Orca knows (a repository, a bot's folder): its name and real path. */
export interface OrcaFolder {
  name: string;
  root: string;
}

/** The bots in `orca bot list --json`'s result, by name (and id when it has one); none for an answer of another shape. */
export function orcaBotsOf(result: unknown): { name: string; id: string | null }[] {
  const bots = (result as { bots?: unknown } | null)?.bots;
  if (!Array.isArray(bots)) return [];
  const seen = new Set<string>();
  return bots
    .flatMap((bot: { name?: unknown; id?: unknown } | null) => (typeof bot?.name === "string" && bot.name.trim() ? [{ name: bot.name.trim(), id: typeof bot.id === "string" && bot.id ? bot.id : null }] : []))
    .filter((bot) => !seen.has(bot.name) && !!seen.add(bot.name))
    .slice(0, BOTS_MAX);
}

/** The bots' folders on disk: each `<botsFolder>/<folder>` whose `bot.json` has an `id`, named by the bot's `name`. */
export function orcaBotFolders(botsFolder: string): { id: string; name: string; root: string }[] {
  let names: string[];
  try {
    names = readdirSync(botsFolder);
  } catch {
    return [];
  }
  return names.flatMap((folder) => {
    if (folder.startsWith(".")) return [];
    const root = join(botsFolder, folder);
    try {
      const said = JSON.parse(readFileSync(join(root, "bot.json"), "utf8")) as { id?: unknown; name?: unknown } | null;
      if (typeof said?.id !== "string" || !said.id) return [];
      return [{ id: said.id, name: typeof said.name === "string" && said.name.trim() ? said.name.trim() : folder, root }];
    } catch {
      return [];
    }
  });
}

/** The Home chat in `orca bot chats --bot <name> --json`'s result: the one marked `home` and not closed, and its last activity; null when none. */
export function orcaHomeChatOf(result: unknown): { chat: string; at: string | null } | null {
  const chats = (result as { chats?: unknown } | null)?.chats;
  if (!Array.isArray(chats)) return null;
  const home = chats.find((chat: { home?: unknown; closed?: unknown } | null) => chat?.home === true && chat.closed !== true) as { id?: unknown; lastActivityAt?: unknown } | undefined;
  const chat = home ? parseInboxOrcaChat(home.id) : null;
  if (!chat) return null;
  const at = typeof home!.lastActivityAt === "number" && Number.isFinite(home!.lastActivityAt) && home!.lastActivityAt > 0 ? new Date(home!.lastActivityAt).toISOString() : null;
  return { chat, at };
}

/** The repositories in `orca repo list --json`'s result (`{ repos: [{ displayName, path }] }`); none for another shape. */
export function orcaReposOf(result: unknown): OrcaFolder[] {
  const repos = (result as { repos?: unknown } | null)?.repos;
  if (!Array.isArray(repos)) return [];
  return repos.flatMap((repo: { displayName?: unknown; name?: unknown; path?: unknown } | null) => {
    const root = typeof repo?.path === "string" && repo.path.startsWith("/") ? repo.path : null;
    if (!root) return [];
    const name = typeof repo?.displayName === "string" && repo.displayName.trim() ? repo.displayName.trim() : typeof repo?.name === "string" && repo.name.trim() ? repo.name.trim() : basename(root);
    return [{ name, root }];
  });
}

export interface InboxOrcaPlaces {
  /** Each bot's Home chat with a session this Inbox knows, as Orca last said. */
  homes(): OrcaBotHome[];
  /** Orca's repositories and the bots' folders, as Orca and the disk last said. */
  folders(): OrcaFolder[];
}

export function createInboxOrcaPlaces(options: {
  environment: AgentEnvironment;
  /** The `orca` a start in Orca runs, with its env; when none, the one found in `environment`. */
  orcaCall?: () => Promise<{ command: string; env: Record<string, string> } | null>;
  /** The Claude Code sessions an Orca chat has been, the live one first (the Orca wake's `sessionsOf`). */
  sessionsOf: (chat: string) => string[];
  now?: () => number;
}): InboxOrcaPlaces {
  const { environment } = options;
  const now = options.now ?? Date.now;
  type Call = { command: string; env: Record<string, string> };
  const orca = async (): Promise<Call | null> => {
    const started = options.orcaCall ? await options.orcaCall().catch(() => null) : null;
    if (started) return started;
    const command = orcaFor(environment, environment.platform);
    return command ? { command, env: orcaChildEnv(environment) } : null;
  };
  const ask = async (call: Call, args: string[]): Promise<unknown> => {
    const said = await environment.run([call.command, ...args], { timeoutMs: READ_TIMEOUT_MS, outputCap: READ_OUTPUT_CAP, env: call.env, cleanEnv: true }).catch(() => null);
    const answer = said && !said.timedOut ? orcaAnswerOf(said.stdout) : null;
    return answer?.ok === true ? answer.result : null;
  };

  /** One value read in the background: the last answer now, a new read once it is old. */
  const kept = <T>(read: () => Promise<T>, empty: T) => {
    let last: { at: number; value: T } | null = null;
    let asking = false;
    return (): T => {
      if (!asking && (!last || now() - last.at > ORCA_PLACES_FRESH_MS)) {
        asking = true;
        void read()
          .catch(() => empty)
          .then((value) => {
            last = { at: now(), value };
          })
          .finally(() => {
            asking = false;
          });
      }
      return last?.value ?? empty;
    };
  };

  const botsFolder = join(environment.homeDir, ".orca", "bots");
  const homeChats = kept(async () => {
    const call = await orca();
    if (!call) return [];
    const bots = orcaBotsOf(await ask(call, ["bot", "list", "--json"]));
    const folders = orcaBotFolders(botsFolder);
    const found = await Promise.all(
      bots.map(async (bot) => {
        const home = orcaHomeChatOf(await ask(call, ["bot", "chats", "--bot", bot.name, "--json"]));
        const root = folders.find((folder) => folder.id === bot.id)?.root ?? null;
        return home ? [{ bot: bot.name, chat: home.chat, root, at: home.at }] : [];
      }),
    );
    return found.flat();
  }, [] as { bot: string; chat: string; root: string | null; at: string | null }[]);

  const folders = kept(async () => {
    const call = await orca();
    const repos = call ? orcaReposOf(await ask(call, ["repo", "list", "--json"])) : [];
    const bots = orcaBotFolders(botsFolder).map(({ name, root }) => ({ name, root }));
    const seen = new Set<string>();
    return [...bots, ...repos].filter((folder) => !seen.has(folder.root) && !!seen.add(folder.root)).slice(0, FOLDERS_MAX);
  }, [] as OrcaFolder[]);

  return {
    homes: () =>
      homeChats().flatMap((home) => {
        const session = options.sessionsOf(home.chat)[0];
        return session ? [{ ...home, session }] : [];
      }),
    folders,
  };
}
