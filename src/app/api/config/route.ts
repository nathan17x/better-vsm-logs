import { connection } from "next/server";
import { ConfigError, loadConfig, parseServer, publicConfig, readServers, saveConfig, type Config } from "@/lib/vsm/config";
import { getHubs } from "@/lib/vsm/hub";
import { SERVER_IDS } from "@/lib/vsm/types";

export async function GET() {
  await connection();
  return Response.json(publicConfig(loadConfig()));
}

/** Saves both servers and switches to them right away. Errors are reported per server. */
export async function PUT(request: Request) {
  try {
    const body = await readServers(request);
    const saved = loadConfig();
    const next: Config = {};
    const errors: Record<string, string> = {};
    for (const id of SERVER_IDS) {
      try {
        const server = parseServer(body[id], saved[id]);
        if (server) next[id] = server;
      } catch (e) {
        if (!(e instanceof ConfigError)) throw e;
        errors[id] = e.message;
      }
    }
    if (Object.keys(errors).length) return Response.json({ errors }, { status: 400 });
    saveConfig(next);
    getHubs().apply(next);
    return Response.json(publicConfig(next));
  } catch (e) {
    if (e instanceof ConfigError) return Response.json({ error: e.message }, { status: 400 });
    console.error("saving config failed:", e);
    return Response.json({ error: "Couldn't save the settings; see the server log" }, { status: 500 });
  }
}
