import { connection } from "next/server";
import { getHubs } from "@/lib/vsm/hub";

// Every log in the server's folder that can be opened, newest first.
export async function GET(request: Request) {
  await connection();
  const history = getHubs().history(new URL(request.url).searchParams.get("source"));
  if (!history) return Response.json({ error: "Unknown source" }, { status: 404 });
  try {
    return Response.json({ files: await history.files() });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
