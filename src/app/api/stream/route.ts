import { connection } from "next/server";
import { getHub, type HubMessage } from "@/lib/vsm/hub";

// Server-Sent Events: a snapshot of recent events, then incremental updates.
export async function GET(request: Request) {
  await connection();
  const hub = getHub();
  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (msg: HubMessage) => {
        controller.enqueue(encoder.encode(`event: ${msg.type}\ndata: ${JSON.stringify(msg)}\n\n`));
      };
      const unsubscribe = hub.subscribe(send);
      const ping = setInterval(() => controller.enqueue(encoder.encode(`: ping\n\n`)), 15_000);
      cleanup = () => {
        clearInterval(ping);
        unsubscribe();
      };
      request.signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {}
      });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
