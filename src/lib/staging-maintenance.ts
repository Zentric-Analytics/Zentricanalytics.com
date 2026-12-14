const maintenanceHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Temporarily unavailable</title></head><body style="font:16px system-ui,sans-serif;max-width:40rem;margin:12vh auto;padding:0 1.25rem;color:#17202a"><main><h1>Temporarily unavailable</h1><p>Zentric Analytics staging is undergoing scheduled maintenance. Please try again shortly.</p></main></body></html>`;

export type StagingMaintenanceResponse = Readonly<{
  status: 503;
  contentType: "application/json; charset=utf-8" | "text/html; charset=utf-8";
  body: string;
}>;

/** A fail-closed request fence used only when the operator explicitly enables maintenance mode. */
export function getStagingMaintenanceResponse(
  path: string,
  method: string,
  appEnv: string | undefined,
  maintenanceMode: string | undefined,
): StagingMaintenanceResponse | null {
  if (appEnv !== "staging" || maintenanceMode !== "true") return null;
  if ((path === "/api/health/live" || path === "/api/health/ready") && method === "GET") return null;

  if (path.startsWith("/api/") || method !== "GET") {
    return {
      status: 503,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({ error: "Service temporarily unavailable for scheduled maintenance." }),
    };
  }

  return { status: 503, contentType: "text/html; charset=utf-8", body: maintenanceHtml };
}
