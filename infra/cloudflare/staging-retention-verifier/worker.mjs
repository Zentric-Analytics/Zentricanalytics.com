function authorized(request, secret) {
  if (!secret || secret.length < 32) return false;
  const provided = request.headers.get("Authorization") ?? "";
  const expected = "Bearer " + secret;
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  return diff === 0;
}

const base = "https://api.cloudflare.com/client/v4/accounts/681d300eefd55d60551307f240378dcb/r2/buckets/zentric-staging-db-backups";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== "GET" || url.search || !["/bucket", "/lock", "/lifecycle"].includes(url.pathname)
      || !authorized(request, env.RETENTION_CHECK_SECRET)) return new Response(null, { status: 403 });
    if (!env.R2_CONFIG_READ) return new Response(null, { status: 503 });
    try {
      // Workers can reject redirect: "error" at construction. Manual never follows a hop, and !ok rejects 3xx.
      const options = {
        headers: { Authorization: "Bearer " + env.R2_CONFIG_READ },
        redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(12000),
      };
      if (url.pathname === "/lifecycle") {
        // The evidence bucket is dedicated to records with no scheduled expiry.
        const evidence = await fetch("https://api.cloudflare.com/client/v4/accounts/681d300eefd55d60551307f240378dcb/r2/buckets/zentric-staging-recovery-evidence/lifecycle", options);
        if (!evidence.ok) throw new Error();
        const policy = await evidence.json();
        if (!policy.success || !Array.isArray(policy.result?.rules) ||
            policy.result.rules.some(rule => rule.enabled && rule.deleteObjectsTransition)) throw new Error();
      }
      const response = await fetch(base + (url.pathname === "/bucket" ? "" : url.pathname), options);
      if (!response.ok) throw new Error();
      const { success, result } = await response.json();
      if (!success || !result) throw new Error();
      const safe = url.pathname === "/bucket" ? { accountId: "681d300eefd55d60551307f240378dcb", name: result.name, jurisdiction: result.jurisdiction, storage_class: result.storage_class }
        : { rules: result.rules.map(({ enabled, prefix, condition, conditions, deleteObjectsTransition }) =>
          ({ enabled, prefix, condition, conditions, deleteObjectsTransition })) };
      return Response.json({ success: true, result: safe }, { headers: { "Cache-Control": "no-store" } });
    } catch {
      return new Response(null, { status: 502 });
    }
  },
};
