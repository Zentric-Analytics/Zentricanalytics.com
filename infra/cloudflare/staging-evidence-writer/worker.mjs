function authorized(request, secret) {
  if (!secret || secret.length < 32) return false;
  const provided = request.headers.get("Authorization") ?? "";
  const expected = "Bearer " + secret;
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  return diff === 0;
}

const failures = "database-archives/staging/restore-failures/";
const prefix = "database-archives/staging/restore-evidence/";
const digest = value => /^[a-f0-9]{64}$/.test(value);
function valid(e) {
  const date = new Date(e.verifiedAt);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== e.verifiedAt ||
      Math.abs(Date.now() - date.getTime()) > 300000) return false;
  const id = /^staging-(\d{4})(\d{2})(\d{2})$/.exec(e.backupId);
  if (!id || typeof e.backupId !== "string") return false;
  const [, year, month, day] = id;
  const expected = "database-archives/staging/daily/" + year + "/" + month + "/" + year + "-" + month + "-" + day + "/hrms-db-" + e.backupId + ".dump.enc";
  return e.schemaVersion === 1 && e.environment === "staging" && e.objectKey === expected &&
    ["initial", "quarterly"].includes(e.runKind) && e.outcome === "success" &&
    e.isolatedPostgresVersion === "18" && e.restoreVerification === "passed" &&
    e.encryptedObjectReadBack === "passed" && e.decryptionAndAuthentication === "passed" &&
    e.ciphertextSha256 === e.archiveSha256 &&
    [e.archiveSha256, e.plaintextArchiveSha256, e.manifestSha256, e.ledgerSha256].every(v => typeof v === "string" && digest(v)) &&
    Number.isSafeInteger(e.durationMs) && e.durationMs > 0 && Number.isSafeInteger(e.databaseBytes) && e.databaseBytes > 0 &&
    (e.annualDisasterRecoveryExercise === null || (e.annualDisasterRecoveryExercise === "passed" &&
      e.runKind === "quarterly" && date.toISOString().slice(5,10) === "01-01")) && Object.keys(e).length === 19;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Service binding only. Fixed, bodyless outage bit, never a restoration record.
    if (url.origin === "https://writer" && url.pathname === "/archive-outage" && !url.search &&
        authorized(request, env.EVIDENCE_STATUS_SECRET) && request.body === null) {
      const key = time => "database-archives/staging/monitor-outages/" + new Date(time).toISOString().slice(0, 10) + ".json";
      const now = Date.now();
      if (request.method === "POST") {
        await env.EVIDENCE.put(key(now), "true", { onlyIf: { etagDoesNotMatch: "*" } });
        return new Response(null, { status: 204 });
      }
      if (request.method === "GET") {
        return Response.json({ today: !!await env.EVIDENCE.head(key(now)), yesterday: !!await env.EVIDENCE.head(key(now - 86400000)) },
          { headers: { "Cache-Control": "no-store" } });
      }
    }
    if (url.pathname === "/restore-failure" && !url.search && request.method === "POST" &&
        authorized(request, env.EVIDENCE_SUBMIT_SECRET)) {
      if (request.body !== null) return new Response(null, { status: 400 });
      const failedAt = new Date().toISOString();
      await env.EVIDENCE.put(failures + failedAt + ".json", JSON.stringify({ failedAt }), { onlyIf: { etagDoesNotMatch: "*" } });
      return new Response(null, { status: 204 });
    }
    if (request.method === "GET" && url.pathname === "/status" && !url.search && authorized(request, env.EVIDENCE_STATUS_SECRET)) {
      const results = [];
      let lastPassed = 0, lastFailed = 0;
      let cursor;
      do {
        const page = await env.EVIDENCE.list({ prefix, cursor });
        for (const item of page.objects) {
          const record = await (await env.EVIDENCE.get(item.key)).json();
          const { environment, outcome, restoreVerification, verifiedAt, annualDisasterRecoveryExercise, runKind } = record;
          if (environment === "staging" && outcome === "success" && restoreVerification === "passed" &&
              Number.isFinite(Date.parse(verifiedAt))) lastPassed = Math.max(lastPassed, Date.parse(verifiedAt));
          if (runKind === "quarterly") results.push({ environment, outcome, restoreVerification, verifiedAt, annualDisasterRecoveryExercise });
        }
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
      // Initial drills can resolve an execution failure, never a quarterly or annual obligation.
      cursor = undefined;
      do {
        const page = await env.EVIDENCE.list({ prefix: failures, cursor });
        for (const item of page.objects) {
          const time = Date.parse(item.key.slice(failures.length, -5));
          if (Number.isFinite(time)) lastFailed = Math.max(lastFailed, time);
        }
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
      if (lastFailed > lastPassed) results.push({ environment: "staging", outcome: "failed", failedAt: new Date(lastFailed).toISOString() });
      return Response.json(results, { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname !== "/restore" || url.search || request.method !== "POST" ||
        !authorized(request, env.EVIDENCE_SUBMIT_SECRET)) return new Response(null, { status: 403 });
    if (!(Number(request.headers.get("content-length")) > 0 && Number(request.headers.get("content-length")) <= 4096)) return new Response(null, { status: 413 });
    try {
      const body = await request.text();
      const e = JSON.parse(body);
      if (!valid(e) || JSON.stringify(e) !== body) return new Response(null, { status: 400 });
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
      const sha256 = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
      const key = prefix + e.verifiedAt.slice(0, 10) + "/" + e.backupId + "-" + sha256 + ".json";
      await env.EVIDENCE.put(key, body, { onlyIf: { etagDoesNotMatch: "*" }, customMetadata: { sha256 } });
      const saved = await env.EVIDENCE.get(key);
      if (!saved || await saved.text() !== body) throw new Error();
      return Response.json({ key, sha256 }, { headers: { "Cache-Control": "no-store" } });
    } catch {
      return new Response(null, { status: 500 });
    }
  },
};
