import { connection } from "next/server";
import { getHubs } from "@/lib/vsm/hub";

// Full raw log lines for one event (fetched when a row is expanded).
export async function GET(_req: Request, ctx: RouteContext<"/api/events/[id]">) {
  await connection();
  const { id } = await ctx.params;
  const detail = getHubs().detail(id);
  if (!detail) return Response.json({ error: "event no longer in memory" }, { status: 404 });
  return Response.json(detail);
}
