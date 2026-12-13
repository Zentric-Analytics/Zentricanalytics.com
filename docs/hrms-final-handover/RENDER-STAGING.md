# Authorized Render staging resources

| Resource | Identifier / value |
| --- | --- |
| Staging Workspace | tea-d86786h9rddc73f2a4hg |
| Web service | srv-d8s6ovvavr4c73fctksg |
| Database | dpg-d8s9itj6sc1c73c6vsl0-a |
| Database name | zentric_analytics_staging |
| PostgreSQL and region | 18, Oregon |
| Email outbox cron | crn-d9lrvgou01pc738ooh3g |
| Live deployment | dep-dcelfa8n74is738qe15g |
| Website | https://staging.zentricanalytics.com |

Web and cron track dev with automatic deployment disabled. Web pull-request previews are disabled. The outbox cron is active and runs every five minutes. The PostgreSQL external IP allowlist is empty. Render MCP verifies metadata and deployment history, but its PostgreSQL query cannot reach that private database and it provides no executable private service shell. The western regional SSH endpoint advertised by Render did not resolve in Cloud. Cloud also denied direct hosted HTTP. The earlier synthetic rehearsal used PostgreSQL 17. Treat live PostgreSQL 18 catalog fingerprints and staging-only guard objects as prerequisites for exact approval.

From the authorized Render **Shell** for the staging web service, or through Render-supported SSH with an authenticated approved identity, run private read-only inspection against the staging database. Prefer a short-lived role scoped to read the needed catalogs and aggregate rows. Verify database identity before doing anything else. Keep credentials in Render or the approved desktop secret store. Obtain narrowly scoped backup and restore access separately. Do not expose the database or widen its public allowlist to bypass the private route.

- [Render staging web service and Shell](https://dashboard.render.com/web/srv-d8s6ovvavr4c73fctksg)
- [Render staging PostgreSQL](https://dashboard.render.com/d/dpg-d8s9itj6sc1c73c6vsl0-a)
- [Render staging outbox cron](https://dashboard.render.com/cron/crn-d9lrvgou01pc738ooh3g)
- [Read-only inventory for the verified database](assets/staging-read-only-inventory.sql)
