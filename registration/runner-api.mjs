export const endpoint = "https://lunch-radar.pages.dev/api/submissions";

export async function call(body) {
  const url = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set("audience", endpoint);
  const auth = await fetch(url, {
    headers: { Authorization: "bearer " + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
    redirect: "error", signal: AbortSignal.timeout(15000),
  });
  if (!auth.ok) throw new Error("Runner identity unavailable");
  const token = (await auth.json()).value;
  if (!token) throw new Error("Missing runner identity");
  const res = await fetch(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body) });
  if (!res.ok) throw new Error("Registration service HTTP " + res.status);
  return res.json();
}
