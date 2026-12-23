import { connection } from "next/server";

// Proxy to the demo streamer's control API so the browser only talks to this app.
const DEMO_URL = process.env.DEMO_CONTROL_URL ?? "http://127.0.0.1:4100";

async function proxy(request: Request, ctx: RouteContext<"/api/demo/[...path]">) {
  await connection();
  const { path } = await ctx.params;
  try {
    const res = await fetch(`${DEMO_URL}/api/${path.join("/")}`, {
      method: request.method,
      body: request.method === "POST" ? await request.text() : undefined,
      headers: { "content-type": "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(2000),
    });
    return new Response(res.body, { status: res.status, headers: { "content-type": "application/json" } });
  } catch {
    return Response.json({ error: "demo streamer not running" }, { status: 503 });
  }
}

export const GET = proxy;
export const POST = proxy;
