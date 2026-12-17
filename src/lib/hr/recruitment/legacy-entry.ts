export type LegacySearchParams = Record<string, string | string[] | undefined>;

const feedbackKeys = ["success", "warning", "error"] as const;
const contextKeys = ["interviewId", "assessmentId", "offerId"] as const;
const recordId = /^[a-zA-Z0-9_-]{1,128}$/;

/** Translate old navigation URLs using only parameters the workspace reads. */
export function recruitmentEntryUrl(path: string, params: LegacySearchParams = {}) {
  const query = new URLSearchParams();
  for (const key of feedbackKeys) {
    const value = params[key];
    if (typeof value === "string" && /^[a-z0-9_]{1,100}$/.test(value)) query.set(key, value);
  }

  const isCase = /^\/hr\/recruitment\/(?!archive$|diagnostics$|oversight$)[^/]+$/.test(path);
  if (isCase && params.stage5Edit === "1") query.set("stage5Edit", "1");
  if (path === "/hr/recruitment" || path === "/hr/recruitment/oversight") {
    if (typeof params.q === "string") query.set("q", params.q);
    if (typeof params.status === "string" && /^[\w -]{1,70}$/.test(params.status)) query.set("status", params.status);
    if (typeof params.stage === "string" && /^[1-8]$/.test(params.stage)) query.set("stage", params.stage);
  }

  let fragment = "";
  if (isCase) {
    for (const key of contextKeys) {
      const value = params[key];
      if (typeof value === "string" && recordId.test(value)) {
        fragment = `#${key.replace(/Id$/, "")}-${value}`;
        break;
      }
    }
    if (!fragment && typeof params.stage === "string" && /^[1-8]$/.test(params.stage)) fragment = `#stage-${params.stage}`;
  }
  return `${path}${query.size ? `?${query}` : ""}${fragment}`;
}
