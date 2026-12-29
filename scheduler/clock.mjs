// Scheduled events only. This Worker cannot serve public requests or accept arbitrary input.
const endpoint = "https://api.github.com/repos/shunsuke83/lunch-radar/actions/workflows/refresh-lunch.yml/dispatches";

export async function wake(event, env, request = fetch, now = Date.now()) {
  if (!["0 0 * * *", "30 1 * * *"].includes(event.cron) ||
      !Number.isFinite(event.scheduledTime) || Math.abs(now - event.scheduledTime) > 30 * 60_000) {
    throw new Error("Ignored invalid or delayed timer");
  }
  if (!env.DISPATCH_TOKEN) throw new Error("Missing scheduler credential");
  const response = await request(endpoint, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + env.DISPATCH_TOKEN,
      "User-Agent": "lunch-radar-refresh-clock", "Content-Type": "application/json" },
    body: JSON.stringify({ ref: "main", inputs: { slot: "morning" } }),
  });
  if (!response.ok) throw new Error("Refresh dispatch failed with HTTP " + response.status);
  console.log("Requested deduplicated morning refresh", new Date(event.scheduledTime).toISOString());
}

export default { async scheduled(event, env) { await wake(event, env); } };
