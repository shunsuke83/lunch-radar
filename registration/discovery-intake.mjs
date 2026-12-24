import { addressKey, previousOccupant } from "./premises.mjs";
import { candidate, dailyLimit, backlogLimit, duplicate, branch, midnight } from "./discovery-rules.mjs";
import { checkAssets, InputError } from "./places.mjs";

// Count all automatic intakes today, even ones the administrator has already processed.
export async function capacity(db, now) {
  const record = await db.prepare("SELECT count(*) AS total, (SELECT count(*) FROM lr_submissions WHERE status='pending') AS allPending, " +
    "coalesce(sum(created>=?),0) AS today, coalesce(sum(status='pending'),0) AS pending " +
    "FROM lr_submissions WHERE json_extract(details,'$.discovery') IS NOT NULL").bind(midnight(now)).first();
  const { today, pending, total, allPending } = record;
  return { today, pending, total, remaining: Math.max(0, Math.min(dailyLimit - today, backlogLimit - pending, 500 - allPending)) };
}

export const intakeGuard = " AND (SELECT count(*) FROM lr_submissions WHERE created>=? AND json_extract(details,'$.discovery') IS NOT NULL) < " +
  dailyLimit + " AND (SELECT count(*) FROM lr_submissions WHERE status='pending' AND json_extract(details,'$.discovery') IS NOT NULL) < " + backlogLimit + " ";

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
  const results = [], accepted = [];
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
    if (!body.dryRun) {
      const saved = await save(db, key, details, now);
      if (!saved.meta.changes) {
        const left = await capacity(db, now);
        results.push(!left.remaining ? "limit" : "queued");
        continue;
      }
    }
    accepted.push({ place_key: key, details: JSON.stringify(details) });
    results.push(body.dryRun ? "eligible" : "submitted");
  }
  return { results, remaining: Math.max(0, limits.remaining - accepted.length) };
}
