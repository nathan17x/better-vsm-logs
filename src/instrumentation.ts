// Start tailing as soon as the server boots, not on the first page view.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getHubs } = await import("./lib/vsm/hub");
    getHubs();
  }
}
