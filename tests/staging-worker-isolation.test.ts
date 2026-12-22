import { expect, it, vi } from "vitest";
import verifier from "../infra/cloudflare/staging-retention-verifier/worker.mjs";
import writer from "../infra/cloudflare/staging-evidence-writer/worker.mjs";
import { createHash } from "node:crypto";

const secret = "x".repeat(40);
const headers = { Authorization: "Bearer " + secret };

it("restricts the retention reader to authenticated fixed configuration GETs", async () => {
  const env = { RETENTION_CHECK_SECRET: secret, R2_CONFIG_READ: "fixture-upstream" };
  const upstream = vi.fn(async () => Response.json({success: true, result: { rules: [], privateField: "omit" }}));
  vi.stubGlobal("fetch", upstream);
  try {
    for (const path of ["/objects", "/lock?bucket=other", "/other/lock"]) {
      expect((await verifier.fetch(new Request("https://test" + path, { headers }), env)).status).toBe(403);
    }
    expect((await verifier.fetch(new Request("https://test/lock"), env)).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
    const result = await verifier.fetch(new Request("https://test/lock", { headers }), env);
    expect(await result.json()).toEqual({ success: true, result: { rules: [] } });
    expect(upstream).toHaveBeenCalledWith(expect.stringMatching(/zentric-staging-db-backups\/lock$/), expect.objectContaining({ redirect: "manual" }));
    for (const route of ["bucket", "lock", "lifecycle"]) {
      upstream.mockClear();
      upstream.mockResolvedValueOnce(Response.redirect("https://other.invalid/", 307));
      expect((await verifier.fetch(new Request("https://test/" + route, { headers }), env)).status).toBe(502);
      expect(upstream).toHaveBeenCalledTimes(1);
      expect(upstream).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/api\.cloudflare\.com\//), expect.objectContaining({ redirect: "manual" }));
    }
    upstream.mockResolvedValueOnce(Response.json({ success: true, result: { rules: [{ enabled: true, deleteObjectsTransition: {} }] } }));
    expect((await verifier.fetch(new Request("https://test/lifecycle", { headers }), env)).status).toBe(502);
    expect(upstream).toHaveBeenLastCalledWith(expect.stringMatching(/zentric-staging-recovery-evidence\/lifecycle$/), expect.anything());
  } finally { vi.unstubAllGlobals(); }
});

it("writes only verified evidence, with conditional creation and a read-back digest", async () => {
  const sha = "a".repeat(64);
  const e = {
    schemaVersion: 1, environment: "staging", backupId: "staging-20261220",
    objectKey: "database-archives/staging/daily/2026/12/2026-12-20/hrms-db-staging-20261220.dump.enc",
    archiveSha256: sha, databaseBytes: 100, runKind: "initial", manifestSha256: sha, ledgerSha256: sha,
    verifiedAt: new Date().toISOString(), encryptedObjectReadBack: "passed", ciphertextSha256: sha,
    decryptionAndAuthentication: "passed", plaintextArchiveSha256: sha, isolatedPostgresVersion: "18",
    restoreVerification: "passed", annualDisasterRecoveryExercise: null, durationMs: 250, outcome: "success",
  };
  const body = JSON.stringify(e);
  const put = vi.fn();
  const env = { EVIDENCE_SUBMIT_SECRET: secret, EVIDENCE: {put, get: async () => ({text: async () => body})} };
  const submit = (data: object, method = "POST") => writer.fetch(new Request("https://test/restore", {
    method, body: JSON.stringify(data), headers: {...headers, "content-length": String(JSON.stringify(data).length)},
  }), env);
  expect((await submit(e, "DELETE")).status).toBe(403);
  expect((await submit({...e, objectKey: "other"})).status).toBe(400);
  expect((await submit({...e, extra: "forbidden"})).status).toBe(400);
  expect(put).not.toHaveBeenCalled();
  const result = await submit(e);
  expect(result.status).toBe(200);
  expect((await result.json()).sha256).toBe(createHash("sha256").update(body).digest("hex"));
  expect(put).toHaveBeenCalledWith(expect.stringMatching(/^database-archives\/staging\/restore-evidence\//), body, expect.objectContaining({onlyIf: {etagDoesNotMatch: "*"}}));
  expect((await submit({...e, durationMs: 251})).status).toBe(500);
});

it("keeps restore failures separate from success evidence and accepts no caller content", async () => {
  const objects = new Map<string,string>();
  const env = { EVIDENCE_SUBMIT_SECRET:secret, EVIDENCE_STATUS_SECRET:"s".repeat(40), EVIDENCE:{
    put:async (key:string,body:string)=>objects.set(key,body),
    list:async (options:object)=>({objects:[...objects.keys()].filter(key=>key.startsWith((options as {prefix:string}).prefix)).map(key=>({key}))}),
    get:async (key:string)=>({text:async()=>objects.get(key)!,json:async()=>JSON.parse(objects.get(key)!)}),
  }};
  const url = "https://test/restore-failure";
  const status = async () => (await writer.fetch(new Request("https://test/status",{headers:{Authorization:"Bearer "+env.EVIDENCE_STATUS_SECRET}}),env)).json();
  expect((await writer.fetch(new Request(url,{method:"POST"}),env)).status).toBe(403);
  expect((await writer.fetch(new Request(url,{method:"POST",headers,body:"unexpected"}),env)).status).toBe(400);
  expect(objects.size).toBe(0);
  expect((await writer.fetch(new Request(url,{method:"POST",headers}),env)).status).toBe(204);
  expect([...objects.keys()][0]).toMatch(/^database-archives\/staging\/restore-failures\//);
  expect(await status()).toMatchObject([{outcome:"failed"}]);
  objects.set("database-archives/staging/restore-evidence/fixture",JSON.stringify({runKind:"initial",environment:"staging",outcome:"success",restoreVerification:"passed",verifiedAt:new Date(Date.now()+1000).toISOString()}));
  expect(await status()).toEqual([]);
});

it("limits the outage bit to the monitor binding and rejects caller data", async () => {
  const put = vi.fn();
  const env = { EVIDENCE_SUBMIT_SECRET:"x".repeat(40), EVIDENCE_STATUS_SECRET:secret, EVIDENCE:{put,get:vi.fn(),head:async()=>null} };
  const post = (host:string,body?:string) => writer.fetch(new Request("https://"+host+"/archive-outage",{headers,method:"POST",body}),env);
  expect((await post("test")).status).toBe(403);
  expect((await post("writer","unexpected")).status).toBe(403);
  expect((await post("writer")).status).toBe(204);
  expect(put).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("/monitor-outages/"),"true",{onlyIf:{etagDoesNotMatch:"*"}});
});
