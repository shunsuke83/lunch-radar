import { addressKey, compareSite, premises } from "./premises.mjs";
import { capacity, discoveryIntake, guard, active, auto, laneSql } from "./discovery-intake.mjs";
import { branch, duplicate, validDate } from "./discovery-rules.mjs";
import { authorizeRunner, digest } from "./auth.mjs";
import { lookup } from "./lookup.mjs";
import { checkAssets, fromKey, identity, InputError, resolveLink, samePlace, validate } from "./places.mjs";

import { assessment, checkedAdvice, checkedEvidence, dueAt, holdUntil, needsConfirmation, proposed, registrationDraft, reviewBudgetWon, reviewStatus, summary } from "./review-policy.mjs";

const origins = new Set(["https://lunch-radar.pages.dev", "https://shunsuke83.github.io"]);
const schema = [
  "CREATE TABLE IF NOT EXISTS lr_submissions (id INTEGER PRIMARY KEY, place_key TEXT UNIQUE NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','approved','published','rejected','conflict')), details TEXT NOT NULL, name_key TEXT NOT NULL, created INTEGER NOT NULL, changed INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '')",
  "CREATE INDEX IF NOT EXISTS lr_queue_status ON lr_submissions(status,id)",
  "CREATE INDEX IF NOT EXISTS lr_queue_match ON lr_submissions(name_key)",
  "CREATE TABLE IF NOT EXISTS lr_sessions (code TEXT PRIMARY KEY, expires INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS lr_limits (bucket TEXT PRIMARY KEY, hits INTEGER NOT NULL, expires INTEGER NOT NULL)",
];
let initialized = false;
export async function initialize(db) {
  await db.prepare(schema[0]).run();
  await db.batch(schema.slice(1).map((s) => db.prepare(s)));
}
const run = (db, sql, ...args) => db.prepare(sql).bind(...args);
const item = (row) => ({
  ...fromKey(row.place_key), id: row.id, status: row.status, created: row.created, changed: row.changed,
  note: row.note, details: JSON.parse(row.details),
});
const byId = (db, id) => run(db, "SELECT * FROM lr_submissions WHERE id=?", id).first();
async function matches(db, details, exceptId) {
  const key = identity(details);
  if (!key.name) return [];
  const { results } = await run(db, "SELECT * FROM lr_submissions WHERE name_key LIKE ? AND id<>? AND status IN ('pending','approved','published')",
    branch(key.name).replace(/\d+호점$/, "") + "%", exceptId).all();
  return results.filter((r) => {
    const existing = JSON.parse(r.details);
    return details.discovery || existing.discovery ? duplicate(details, existing) : samePlace(key, identity(existing));
  });
}

async function insertPending(db, placeKey, details, now) {
  const key = identity(details);
  // Keep the atomic distance guard. Exempt only already-read versions whose explicit
  // floor or unit differs. A concurrent insert or edit still participates in the guard.
  const separate = [];
  if (key.site?.floor || key.site?.units?.length) {
    const prior = await run(db, "SELECT id,changed,details FROM lr_submissions WHERE name_key=? " +
      "AND status IN ('pending','approved','published')", key.name).all();
    for (const row of prior.results) {
      if (compareSite(key.site, premises(JSON.parse(row.details).address)) === "different") {
        separate.push(row.id + ":" + row.changed);
      }
    }
  }
  const quota = guard(details.discovery, now);
  return run(db, "INSERT INTO lr_submissions (place_key,status,details,name_key,created,changed) " +
    "SELECT ?,'pending',?,?,?,? WHERE (SELECT count(*) FROM lr_submissions WHERE " + active + ") < 500 " +
    "AND NOT EXISTS (SELECT 1 FROM lr_submissions WHERE name_key=? AND name_key<>'' AND status IN ('pending','approved','published') " +
    "AND (id || ':' || changed) NOT IN (SELECT value FROM json_each(?)) " +
    "AND ((? <> '' AND json_extract(details,'$.address')=?) OR " +
    "((json_extract(details,'$.location.lat')-?)*111000*(json_extract(details,'$.location.lat')-?)*111000+" +
    "(json_extract(details,'$.location.lng')-?)*89000*(json_extract(details,'$.location.lng')-?)*89000 <= 2500))) " +
    quota.where +
    "ON CONFLICT(place_key) DO NOTHING",
    placeKey, JSON.stringify(details), key.name, now, now, key.name, JSON.stringify(separate), details.address || "", details.address || "",
    key.lat ?? null, key.lat ?? null, key.lng ?? null, key.lng ?? null, ...quota.args).run();
}

async function publicLink(env, body, submit, now, request) {
  const db = env.DB;
  const link = await resolveLink(body.link, request);
  const duplicate = await checkAssets(env.ASSETS, link.key);
  if (duplicate) return { ...link, status: "exists", name: duplicate };
  const prior = await run(db, "SELECT id FROM lr_submissions WHERE place_key=?", link.key).first();
  if (prior) return { ...link, status: "queued" };
  const details = await lookup(link, request);
  const match = await checkAssets(env.ASSETS, link.key, details);
  if (match) return { ...link, status: "exists", name: match };
  if ((await matches(db, details, 0)).length) return { ...link, status: "queued" };
  if (!submit) return { ...link, status: "ready", details };
  // Server re-resolves the canonical place. No user-supplied metadata or reviewer fields are stored.
  const result = await insertPending(db, link.key, details, now);
  if (!result.meta.changes) {
    if (await run(db, "SELECT id FROM lr_submissions WHERE place_key=?", link.key).first() ||
        (await matches(db, details, 0)).length) return { ...link, status: "queued" };
    throw new InputError("등록 대기 목록이 가득 찼습니다. 나중에 다시 시도해 주세요.");
  }
  return { ...link, status: "submitted", id: result.meta.last_row_id, details };
}

async function review(env, body, now) {
  const db = env.DB;
  if (body.action === "list") {
    const states = ["pending", "approved", "rejected", "published", "conflict", "held", "archived"];
    if (!states.includes(body.status)) throw new InputError("상태를 확인해 주세요.");
    const source = body.source ?? "all";
    if (!["all", "manual", "auto", "opening", "changed", "ordinary"].includes(source)) throw new InputError("접수 경로를 확인해 주세요.");
    const filter = source === "all" ? "" : source === "auto" ? " AND " + auto : " AND (" + laneSql + ")='" + source + "'";
    const projected = "CASE WHEN status='pending' AND json_extract(details,'$.hold') IS NOT NULL THEN " +
      "CASE WHEN json_extract(details,'$.hold.archiveAt')<=? THEN 'archived' ELSE 'held' END ELSE status END";
    const before = Number.isSafeInteger(body.before) && body.before > 0 ? body.before : Number.MAX_SAFE_INTEGER;
    const { results } = await run(db, "SELECT * FROM lr_submissions WHERE (" + projected + ")=? AND id<?" + filter +
      " ORDER BY id DESC LIMIT 51", now, body.status, before).all();
    const counts = await run(db, "SELECT (" + projected + ") AS state, count(*) AS n FROM lr_submissions WHERE 1" +
      filter + " GROUP BY state", now).all();
    return { reviewBudgetWon, rows: results.slice(0, 50).map(r => {
      const row = item(r);
      return { ...row, status: reviewStatus(row, now), assessment: assessment(row.details, now),
        needsReview: needsConfirmation(row.details) };
    }), more: results.length > 50, counts: Object.fromEntries(counts.results.map((r) => [r.state, r.n])) };
  }
  if (!Number.isSafeInteger(body.id)) throw new InputError("등록 번호를 확인해 주세요.");
  const row = await byId(db, body.id);
  if (!row || !["pending", "conflict"].includes(row.status) || row.changed !== body.changed) {
    throw new InputError("이미 처리되었거나 변경된 요청입니다. 목록을 새로고침해 주세요.");
  }
  const original = JSON.parse(row.details);
  const history = original.history ?? [];
  const version = Math.max(now, row.changed + 1);
  const store = async (state, details, note, action) => {
    const event = { action, at: version, note };
    details.history = [...history.slice(-29), event];
    // Two tabs might approve opposite providers for the same place at once.
    // Check both map IDs inside the update as well as the prior name check.
    const guardMaps = state === "approved" ?
      " AND NOT EXISTS (SELECT 1 FROM lr_submissions m WHERE m.id<>? AND m.status IN ('approved','published')" +
      " AND (m.place_key=? OR coalesce(json_extract(m.details,'$.advice.other')," +
      " json_extract(m.details,'$.verification.peer.key')) IN (?,?)))" : "";
    const other = details.advice?.other || details.verification?.peer?.key || "";
    const result = await run(db, "UPDATE lr_submissions SET status=?,details=?,name_key=?,note=?,changed=? WHERE id=? AND changed=? AND status=?" + guardMaps,
      state, JSON.stringify(details), identity(details).name, note, version, row.id, row.changed, row.status,
      ...(guardMaps ? [row.id, other, row.place_key, other] : [])).run();
    if (!result.meta.changes) throw new InputError(guardMaps ? "이미 처리됐거나 같은 지도 지점이 등록됐습니다. 목록을 새로고침해 주세요." : "동시에 다른 관리자가 처리한 요청입니다.");
    return { status: details.hold ? "held" : state };
  };
  if (body.action === "annotate") {
    if (row.status !== "pending" || original.hold || row.place_key !== body.key)
      throw new InputError("대기 중인 매장의 접수번호와 지도를 확인해 주세요.");
    // Only this metadata field can change. No map edits, queue decisions or publication.
    const advice = body.advice === null ? null : checkedAdvice(body.advice, now);
    const result = await run(db, "UPDATE lr_submissions SET details=json_patch(json_remove(details,'$.advice'),json(?)),changed=? " +
      "WHERE id=? AND changed=? AND status='pending'", JSON.stringify({advice}), version, row.id, row.changed).run();
    if (!result.meta.changes) throw new InputError("다른 관리자가 변경한 요청입니다. 새로고침해 주세요.");
    return { status: "pending", saved: true };
  }
  if (body.action === "hold") {
    if (row.status !== "pending" || original.hold) throw new InputError("대기 중인 신청을 선택해 주세요.");
    if (body.reason === "opening" && !validDate(body.date)) throw new InputError("개업 예정일을 확인해 주세요.");
    const hold = holdUntil(body.reason, body.date, now);
    const reason = { opening: "개업 예정 " + (body.date || ""), missing: "정보 부족", duplicate: "중복 의심" }[hold.reason];
    return store("pending", { ...original, hold }, reason, "hold");
  }
  if (body.action === "resume") {
    if (!original.hold) throw new InputError("보류 중인 신청을 선택해 주세요.");
    delete original.hold;
    return store("pending", original, "", "resume");
  }
  if (original.hold) throw new InputError("보류를 해제한 뒤 검토해 주세요.");
  const fromReport = body.action === "register";
  if (fromReport || body.action === "approve") {
    const evidence = original.discovery;
    if (fromReport && (body.confirmed !== true || row.status !== "pending" || body.key !== row.place_key ||
        !assessment(original, now).canRegister)) throw new InputError("체크 등록 조건이 맞지 않습니다. 매장별 검토가 필요합니다.");
    if (!fromReport && body.bulk && (body.confirmed !== true || row.status !== "pending" || !assessment(original, now).ready))
      throw new InputError("지도와 상세 정보를 개별 검토해 주세요.");
    if (original.verification?.lunch === "no") throw new InputError("점심 미영업 매장은 재확인이 필요합니다.");
    const originalAddress = original.address;
    const details = validate(fromReport ? registrationDraft(original) : body.bulk ? proposed(original) : body.details);
    if (evidence?.permit?.id && (addressKey(originalAddress) !== addressKey(details.address) ||
        compareSite(premises(originalAddress), premises(details.address)) === "different")) {
      throw new InputError("인허가 근거와 다른 주소입니다. 해당 지점의 지도 링크로 다시 등록해 주세요.");
    }
    if (original.advice) details.advice = original.advice;
    if (evidence) {
      if (needsConfirmation(original) &&
          body.details?.reviewedEvidence !== true) throw new InputError("점심 영업과 이전 상호·인허가 단서를 확인해 주세요.");
      details.discovery = evidence;
      if (original.verification) details.verification = original.verification;
    }
    const other = details.advice?.other || details.verification?.peer?.key;
    const existing = await checkAssets(env.ASSETS, row.place_key, details) ||
      (other && await checkAssets(env.ASSETS, other));
    if (existing) throw new InputError("이미 등록된 매장입니다. " + existing);
    const others = await matches(db, details, row.id);
    if (others.some((x) => ["approved", "published"].includes(x.status))) {
      throw new InputError("이미 승인된 매장과 상호 및 위치가 같습니다.");
    }
    return store("approved", details, "", fromReport ? "register" : "approve");
  }
  if (body.action !== "reject") throw new InputError("잘못된 검토 요청입니다.");
  return store("rejected", original, String(body.note || "반려").trim().slice(0, 120), "reject");
}

// Only the existing discovery workflow can read automatic review targets. Never
// send manual requests, session data, reviewer notes or full records to CI.
async function verifyQueue(db, body, now) {
  if (body.action === "reviewSnapshot") {
    const { results } = await db.prepare("SELECT * FROM lr_submissions WHERE status='pending'").all();
    const rows = results.map(item);
    const targets = rows.filter(r => r.details.discovery && reviewStatus(r, now) !== "archived" && dueAt(r.details) <= now)
      .sort((a,b) => dueAt(a.details) - dueAt(b.details) || a.id - b.id).slice(0, 50)
      .map(({ id, key, changed, details: d }) => ({ id, key, changed, name: d.name, address: d.address,
        location: d.location, permitId: d.discovery.permit?.id }));
    const stages = await db.prepare("SELECT status,count(*) AS n FROM lr_submissions " +
      "WHERE status IN ('approved','published','conflict') GROUP BY status").all();
    const pipeline = { approved:0, published:0, conflict:0 };
    for (const {status,n} of stages.results) pipeline[status] = n;
    return { stats: summary(rows, now), targets: body.due === true ? targets : [], capacity: await capacity(db, now), pipeline };
  }
  if (!Array.isArray(body.rows) || !body.rows.length || body.rows.length > 8)
    throw new InputError("검증 저장 개수를 확인해 주세요.");
  const checks = body.rows.map(v => {
    if (!Number.isSafeInteger(v.id) || !Number.isSafeInteger(v.changed)) throw new InputError("신청 정보 오류");
    const checked = checkedEvidence(v, now);
    return run(db, "UPDATE lr_submissions SET details=json_set(details,'$.verification',json(?)),changed=max(changed+1,?) " +
      "WHERE id=? AND changed=? AND status='pending' AND " + auto +
      " AND coalesce(json_extract(details,'$.hold.archiveAt'),?)>? AND coalesce(json_extract(details,'$.hold.due'),0)<=?" +
      " AND place_key NOT LIKE ?",
      JSON.stringify(checked), now, v.id, v.changed, now + 1, now, now,
      checked.peer?.key ? fromKey(checked.peer.key).provider + ":%" : "");
  });
  const result = await db.batch(checks);
  return { saved: result.reduce((count, r) => count + r.meta.changes, 0) };
}

// Only the repository's main-branch workflow can grant a session or acknowledge a push.
async function automation(db, body, now) {
  if (body.action === "probe") {
    await db.prepare("SELECT id FROM lr_submissions LIMIT 1").first();
    return { ok: true };
  }
  if (body.action === "pair") {
    if (!/^[a-f0-9]{64}$/.test(body.code)) throw new InputError("잘못된 연결 코드입니다.");
    await db.batch([
      run(db, "DELETE FROM lr_sessions WHERE expires<=?", now),
      run(db, "INSERT INTO lr_sessions(code,expires) VALUES(?,?) ON CONFLICT(code) DO NOTHING", body.code, now + 3600000),
    ]);
    return { paired: true };
  }
  if (body.action === "export") {
    const { results } = await db.prepare("SELECT * FROM lr_submissions WHERE status='approved' ORDER BY id LIMIT 50").all();
    return { rows: results.map(item) };
  }
  if (!Array.isArray(body.receipts) || body.receipts.length > 50) throw new InputError("잘못된 처리 결과입니다.");
  const changes = body.receipts.map((r) => {
    if (!Number.isSafeInteger(r.id) || !Number.isSafeInteger(r.changed) ||
        !["published", "conflict"].includes(r.status)) throw new InputError("잘못된 처리 결과입니다.");
    return run(db, "UPDATE lr_submissions SET status=?, changed=?, note=? WHERE id=? AND status='approved' AND changed=?",
      r.status, now, r.status === "published" ? "" : "게시 전 중복 또는 데이터 오류가 발견됐습니다.", r.id, r.changed);
  });
  if (changes.length) await db.batch(changes);
  return { ok: true };
}

export async function handle(request, env, { network = fetch, authorize = authorizeRunner, now = Date.now() } = {}) {
  const origin = request.headers.get("Origin");
  const headers = { "Cache-Control": "no-store", "Vary": "Origin", "X-Content-Type-Options": "nosniff" };
  const send = (data, status = 200) => Response.json(data, { status, headers });
  const denied = () => send({ error: "관리자 연결이 필요하거나 만료됐습니다." }, 403);
  if (origin) {
    if (!origins.has(origin)) return denied();
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization";
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
  }
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return send({ error: "POST only" }, 405);
  if (!/^application\/json\b/i.test(request.headers.get("content-type") || "") ||
      Number(request.headers.get("content-length") || 0) > 8192) return send({ error: "Invalid request" }, 400);
  try {
    const reader = request.body?.getReader();
    if (!reader) throw new InputError("요청이 비어 있습니다.");
    let raw = "", size = 0;
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.length) > 8192) {
        await reader.cancel();
        return send({ error: "요청이 너무 큽니다." }, 413);
      }
      raw += decoder.decode(value, { stream: true });
    }
    let body;
    try { body = JSON.parse(raw + decoder.decode()); } catch { throw new InputError("JSON 형식을 확인해 주세요."); }
    const action = body?.action;
    const checks = ["reviewSnapshot", "recordChecks"].includes(action);
    const discovery = checks || ["discover", "discoveryState"].includes(action);
    const runner = discovery || ["probe", "pair", "export", "ack"].includes(action);
    const admin = ["list", "register", "annotate", "approve", "reject", "hold", "resume", "logout"].includes(action);
    if (!runner && !admin && !["health", "inspect", "submit"].includes(action)) throw new InputError("지원하지 않는 작업입니다.");
    const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1];
    if (runner && (!token || !(await authorize(token, action === "pair", discovery)))) return denied();
    if (admin && (!token || !/^[a-f0-9]{64}$/.test(token))) return denied();
    const db = env.DB;
    if (!initialized) {
      await initialize(db);
      initialized = true;
    }
    if (action === "health") {
      await db.prepare("SELECT id FROM lr_submissions LIMIT 1").first();
      return send({ ok: true });
    }
    if (checks) return send(await verifyQueue(db, body, now));
    if (discovery) return send(await discoveryIntake(env, body, now, insertPending));
    if (runner) return send(await automation(db, body, now));
    if (admin) {
      const code = await digest(token);
      if (!await run(db, "SELECT code FROM lr_sessions WHERE code=? AND expires>?", code, now).first()) return denied();
      if (action === "logout") {
        await run(db, "DELETE FROM lr_sessions WHERE code=?", code).run();
        return send({ ok: true });
      }
      return send(await review(env, body, now));
    }
    const slice = Math.floor(now / 600000);
    const bucket = await digest(slice + ":" + (request.headers.get("cf-connecting-ip") || "local"));
    const quota = await run(db, "INSERT INTO lr_limits(bucket,hits,expires) VALUES(?,1,?) " +
      "ON CONFLICT(bucket) DO UPDATE SET hits=hits+1 RETURNING hits", bucket, now + 1200000).first();
    if (quota.hits === 1) await run(db, "DELETE FROM lr_limits WHERE expires<=?", now).run();
    if (quota.hits > 100) return send({ error: "요청이 많습니다. 10분 후 다시 시도해 주세요." }, 429);
    return send(await publicLink(env, body, action === "submit", now, network));
  } catch (error) {
    if (error instanceof InputError) return send({ error: error.message }, 400);
    return send({ error: "등록 서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요." }, 503);
  }
}
