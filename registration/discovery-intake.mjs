import { addressKey, previousOccupant } from "./premises.mjs";
import { candidate, duplicate, branch, midnight, lanes, lane } from "./discovery-rules.mjs";
import { checkAssets, InputError } from "./places.mjs";

// Classify historical rows in place. Do not move, drop, or re-submit the old backlog.
export const active = "status='pending' AND json_extract(details,'$.hold') IS NULL";
export const auto = "json_extract(details,'$.discovery') IS NOT NULL";
export const laneSql = `CASE
  WHEN json_extract(details,'$.discovery') IS NULL THEN 'manual'
  WHEN json_extract(details,'$.discovery.previous') IS NOT NULL
    OR json_extract(details,'$.discovery.legacy') IS NOT NULL
    OR json_extract(details,'$.discovery.permit.changedOnly')=1 THEN 'changed'
  WHEN json_extract(details,'$.discovery.newOpening')=1
    OR json_extract(details,'$.discovery.announcement') IS NOT NULL
    OR json_extract(details,'$.discovery.permit') IS NOT NULL THEN 'opening'
  ELSE 'ordinary' END`;

// Check inside the insert as well, including submissions processed earlier today.
export function guard(info, now) {
  if (!info) return { where: "", args: [] };
  const name = lane(info);
  return {
    where: ` AND (SELECT count(*) FROM lr_submissions WHERE created>=? AND (${laneSql})=?) < ?
      AND (SELECT count(*) FROM lr_submissions WHERE ${active} AND (${laneSql})=?) < ? `,
    args: [midnight(now), name, lanes[name].daily, name, lanes[name].limit],
  };
}
export async function capacity(db, now) {
  const { results } = await db.prepare(`SELECT (${laneSql}) AS kind, count(*) AS total,
    sum(created>=?) AS today, sum(${active}) AS pending FROM lr_submissions GROUP BY kind`)
    .bind(midnight(now)).all();
  const groups = {}, state = { today: 0, total: 0, pending: 0, remaining: 0, groups };
  let occupancy = 0;
  for (const [kind, rule] of Object.entries(lanes)) {
    const { today = 0, pending = 0, total = 0 } = results.find(r => r.kind === kind) ?? {};
    const remaining = Math.max(0, Math.min(rule.daily - today, rule.limit - pending));
    groups[kind] = { today, pending, remaining, ...rule };
    state.today += today;
    state.total += total;
    state.pending += pending;
    state.remaining += remaining;
  }
  for (const r of results) occupancy += r.pending;
  state.remaining = Math.max(0, Math.min(500 - occupancy, state.remaining));
  return state;
}

export async function discoveryIntake(env, body, now, save) {
  const db = env.DB;
  const limits = await capacity(db, now);
  if (body.action === "discoveryState") return limits;
  if (typeof body.dryRun !== "boolean" || !Array.isArray(body.rows) || !body.rows.length || body.rows.length > 4) {
    throw new InputError("잘못된 자동 발견 요청입니다.");
  }
  const response = await env.ASSETS.fetch("https://lunch-radar.pages.dev/registration-index/nearby.json");
  if (!response.ok) throw new Error("Office index unavailable");
  const { office, rows } = await response.json();
  if (!Array.isArray(rows) || !Number.isFinite(office?.lat) || !Number.isFinite(office?.lng)) throw new Error("Office index unavailable");
  const preflight = body.dryRun && body.preflight === true;
  const results = [], accepted = [], groups = [];
  const used = { opening: 0, changed: 0, ordinary: 0 };
  for (const input of body.rows) {
    let found;
    try { found = candidate(input, office, now); }
    catch (err) {
      if (!(err instanceof InputError)) throw err;
      results.push("invalid");
      continue;
    }
    const { key, details } = found;
    if (rows.some((r) => duplicate(r, details)) || await checkAssets(env.ASSETS, key, details)) {
      results.push("exists");
      continue;
    }
    // Include previously rejected and conflicted submissions so a different provider
    // cannot silently re-introduce the same restaurant on the next scan.
    const street = addressKey(details.address);
    const prior = await db.prepare("SELECT place_key, details FROM lr_submissions WHERE place_key=? OR name_key LIKE ? " +
      "OR json_extract(details,'$.discovery.permit.id')=? OR instr(json_extract(details,'$.address'),?)>0")
      .bind(key, branch(details.name) + "%", details.discovery.permit?.id ?? null, street || null).all();
    const history = [...prior.results, ...accepted].map((r) => ({ key: r.place_key, ...JSON.parse(r.details) }));
    if (history.some((r) => r.key === key || duplicate(r, details))) {
      results.push("queued");
      continue;
    }
    const previous = previousOccupant(details, [...rows, ...history]);
    if (previous) details.discovery.previous = previous;
    if (!preflight && accepted.length >= limits.remaining) { results.push("limit"); continue; }
    const kind = lane(details.discovery);
    if (!preflight && used[kind] >= limits.groups[kind].remaining) { results.push("limit"); continue; }
    if (!body.dryRun) {
      const saved = await save(db, key, details, now);
      if (!saved.meta.changes) {
        const left = await capacity(db, now);
        results.push(!left.remaining || !left.groups[kind].remaining ? "limit" : "queued");
        continue;
      }
    }
    used[kind]++;
    groups.push(kind);
    accepted.push({ place_key: key, details: JSON.stringify(details) });
    results.push(body.dryRun ? "eligible" : "submitted");
  }
  return { results, groups, remaining: Math.max(0, limits.remaining - accepted.length) };
}
