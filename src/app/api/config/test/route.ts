import { ConfigError, isServerId, loadConfig, parseServer, readServers } from "@/lib/vsm/config";
import { LOG_EXCLUDE, LOG_INCLUDE } from "@/lib/vsm/hub";
import { SmbFileSource, SourceError } from "@/lib/vsm/source";
import type { TestResult } from "@/lib/vsm/types";

const TAIL_BYTES = 64 * 1024;

/** Connects once with the given settings, finds the active log and reads its last few lines. */
export async function POST(request: Request) {
  let source: SmbFileSource | null = null;
  const reply = (r: TestResult) => Response.json(r);
  try {
    const body = await readServers(request);
    if (!isServerId(body.id)) throw new ConfigError("Unknown server");
    const cfg = parseServer(body.server, loadConfig()[body.id]);
    if (!cfg) throw new ConfigError("Fill in the server's details first");
    source = new SmbFileSource(cfg);
    const files = (await source.list()).filter((f) => LOG_INCLUDE.test(f.name) && !LOG_EXCLUDE.test(f.name));
    const file = files.sort((a, b) => b.rank - a.rank)[0]?.name;
    if (!file) return reply({ ok: false, message: "Connected, but there are no .log files in this folder" });
    const { size } = (await source.read(file, 0, 0)) ?? { size: 0 };
    const tail = await source.read(file, Math.max(0, size - TAIL_BYTES), TAIL_BYTES);
    const lastEntry = tail?.data.toString("utf8").match(/^@\d\d:\d\d:\d\d\.\d{3}/gm)?.at(-1)?.slice(1);
    if (!lastEntry) return reply({ ok: false, message: "Connected, but the newest log doesn't look like a VSM log", file, size });
    return reply({ ok: true, message: "Connected", file, size, lastEntry });
  } catch (e) {
    if (e instanceof ConfigError || e instanceof SourceError) return reply({ ok: false, message: e.message });
    throw e;
  } finally {
    source?.dispose();
  }
}
