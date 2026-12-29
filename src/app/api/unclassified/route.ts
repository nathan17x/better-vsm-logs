import { connection } from "next/server";
import { getHubs } from "@/lib/vsm/hub";

// Download every unclassified log entry still in memory for one source, as a text report.
export async function GET(request: Request) {
  await connection();
  const source = new URL(request.url).searchParams.get("source");
  const report = getHubs().unclassified(source);
  if (report == null) return Response.json({ error: "Unknown source" }, { status: 404 });
  const stamp = new Date().toISOString().slice(0, 19).replace("T", " ").replaceAll(":", "-");
  return new Response(report, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="vsm-unclassified ${source} ${stamp}.txt"`,
      "Cache-Control": "no-store",
    },
  });
}
