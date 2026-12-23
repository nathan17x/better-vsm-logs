// Start tailing as soon as the server boots, not on the first page view.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getHub } = await import("./lib/vsm/hub");
    getHub();
  }
}
