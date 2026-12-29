import { connection } from "next/server";
import { getHubs } from "@/lib/vsm/hub";
import type { Category } from "@/lib/vsm/types";

// A page of events from one log file. Replies "loading" with progress until the file has been read.
export async function GET(request: Request) {
  await connection();
  const p = new URL(request.url).searchParams;
  const history = getHubs().history(p.get("source"));
  if (!history) return Response.json({ error: "Unknown source" }, { status: 404 });
  const number = (key: string) => {
    const v = p.get(key);
    return v && Number.isFinite(+v) ? +v : undefined;
  };
  const labels = p.get("labels");
  try {
    const page = await history.page(p.get("file") ?? "", {
      labels: labels == null ? null : new Set(labels.split(",") as Category[]),
      q: (p.get("q") ?? "").trim().toLowerCase(),
      at: number("at"),
      before: number("before"),
      after: number("after"),
    });
    if (!page) return Response.json({ error: "This log is no longer in the folder" }, { status: 404 });
    return Response.json(page);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
