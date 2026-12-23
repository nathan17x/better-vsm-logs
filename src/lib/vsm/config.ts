import fs from "node:fs";
import path from "node:path";
import { SERVER_IDS, type ServerId, type ServerSettings } from "./types";

/** A VSM server's log folder as stored on disk. */
export interface ServerConfig {
  /** Host or IP, optionally ":port". */
  address: string;
  /** Share plus any subfolders: "Logs" or "D$\VSM\Logs". */
  folder: string;
  /** "user", "DOMAIN\user" or "user@domain". */
  username: string;
  password: string;
}

export type Config = Partial<Record<ServerId, ServerConfig>>;

const FILE = path.resolve(/* turbopackIgnore: true */ process.env.VSM_CONFIG_FILE ?? "./data/config.json");

export function loadConfig(): Config {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.error(`can't read ${FILE}:`, e);
    return {};
  }
}

export function saveConfig(config: Config) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  // Holds passwords: owner-only, and swapped in whole so a crash can't leave half a file.
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

/** What the browser may see: everything but the password. */
export function publicConfig(config: Config): Record<ServerId, ServerSettings> {
  const view = (c?: ServerConfig): ServerSettings => ({
    address: c?.address ?? "",
    folder: c?.folder ?? "",
    username: c?.username ?? "",
    hasPassword: Boolean(c?.password),
  });
  return { primary: view(config.primary), secondary: view(config.secondary) };
}

export class ConfigError extends Error {}

/**
 * Validates one server's form input. Returns null when it's blank (server not used).
 * Accepts a full path pasted into either field: \\server\share\folder or smb://server/share/folder.
 */
export function parseServer(input: unknown, saved?: ServerConfig): ServerConfig | null {
  const raw = (input ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : "");
  const tidy = (s: string) => s.trim().replace(/^smb:/i, "").replace(/\//g, "\\");
  let address = tidy(str("address"));
  let folder = tidy(str("folder"));
  if (folder.startsWith("\\\\")) {
    const [host, ...rest] = folder.slice(2).split("\\");
    address ||= host;
    if (host.toLowerCase() !== address.replace(/^\\+/, "").split("\\")[0].toLowerCase())
      throw new ConfigError(`The folder is on "${host}" but the address is "${address}"`);
    folder = rest.join("\\");
  }
  address = address.replace(/^\\+/, "");
  if (address.includes("\\")) {
    const [host, ...rest] = address.split("\\");
    address = host;
    folder ||= rest.join("\\");
  }
  folder = folder.split("\\").filter(Boolean).join("\\");
  const username = str("username").trim();
  let password = str("password");
  if (!address && !folder && !username && !password) return null;

  if (!address) throw new ConfigError("Enter the server's address");
  if (!/^[a-z0-9]([a-z0-9._-]*[a-z0-9])?(:\d{1,5})?$/i.test(address)) throw new ConfigError("That address isn't a valid host name or IP");
  if (!folder) throw new ConfigError("Enter the shared folder that holds the logs");
  const drive = /^([a-z]):(.*)$/i.exec(folder);
  if (drive)
    throw new ConfigError(`Use the share name, not a drive letter. The hidden admin share for this path is ${drive[1].toUpperCase()}$${drive[2]}`);
  if (/[<>:"|?*]/.test(folder) || folder.split("\\").includes("..")) throw new ConfigError("That folder name isn't valid");
  if (!username) throw new ConfigError("Enter a username");
  if (!password) {
    // The saved password is only reused for the same server and account. Otherwise anyone who can
    // open this page could point it at their own machine and collect the login.
    if (!saved?.password) throw new ConfigError("Enter the password");
    if (saved.address.toLowerCase() !== address.toLowerCase() || saved.username !== username)
      throw new ConfigError("Enter the password again, because the address or username changed");
    password = saved.password;
  }
  return { address, folder, username, password };
}

/** Request body of the config routes. JSON only, so other websites can't submit it from a browser. */
export async function readServers(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get("content-type")?.startsWith("application/json")) throw new ConfigError("Expected JSON");
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") throw new ConfigError("Expected JSON");
  return body as Record<string, unknown>;
}

export function isServerId(v: unknown): v is ServerId {
  return SERVER_IDS.includes(v as ServerId);
}
