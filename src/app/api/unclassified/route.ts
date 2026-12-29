import { connection } from "next/server";
import { getHubs } from "@/lib/vsm/hub";

// Download the unclassified log entries of one source as a text report: those still in memory, or
// with `file`, those in an old log that is open.
export async function GET(request: Request) {
  await connection();
  const params = new URL(request.url).searchParams;
  const source = params.get("source");
  const report = getHubs().unclassified(source, params.get("file"));
  if (report == null) return Response.json({ error: "Unknown source, or the log is no longer open" }, { status: 404 });
  const stamp = new Date().toISOString().slice(0, 19).replace("T", " ").replaceAll(":", "-");
  return new Response(report, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="vsm-unclassified ${source} ${stamp}.txt"`,
      "Cache-Control": "no-store",
    },
  });
}
