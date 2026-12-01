# Archived controlled reproduction harness

These are exact non-secret copies of helpers used in the mission. They are evidence, not production entry points. No fixture-password, dotenv file, DB dump/data directory or provider secret is included. The browser account/password and MFA seed embedded in seed-browser.cjs are synthetic local fixtures only.

Run from the repository parent with the helpers restored under level2/ZA-LEVEL2-PRODUCTION-ACCEPTANCE-AND-RELEASE-READINESS. The runner expects that exact owned identity,127.0.0.1:55439 and za_mission_20261130. Restore deny-network.cjs at the verification/ZA-STABILIZATION-INDEPENDENT-VERIFICATION path referenced by the original runner. Retain stripped inherited environment and blanked real dotenv keys.

Do not execute database.cjs init over existing pg-data; it deliberately refuses. Do not delete existing evidence/data to bypass the refusal. PostgreSQL17.12 portable binaries are an external prerequisite at work/pg-isolated/pgsql/bin; dependency installation and migration commands must remain within a newly verified synthetic target. Existing fixture recovery/start is an operator action after exact data-directory/port identity review. This archive does not provide a live connection or authorize shared migrations.

Use new unique run labels: existing command/log files are write-once. Offline: node level2/ZA-LEVEL2-PRODUCTION-ACCEPTANCE-AND-RELEASE-READINESS/run.cjs UNIQUE_LABEL node_modules/vitest/vitest.mjs run. PG: use label sql-UNIQUE_LABEL plus --config vitest.postgres.config.ts. The SQL prefix requires an owned database-identity.json and private local fixture password. Never substitute real provider/DB credentials.

The build helper requires a new snapshot name and excludes actual dotenv files, .git, prior build/private roots and node_modules; the dependency directory is linked. It runs Next directly with synthetic configuration. Browser server uses direct Next on localhost3103, console email, deletion/delivery flags off and external fetch denial. No worker launcher is used.

The restore helper creates a new random database only within the verified owned cluster. It does not restore live roles/privileges or demonstrate cloud PITR. Helpers must not be reused against live data.

PDF helpers are archived too. Restore them under parent/tmp/pdfs before use so their relative root calculation matches the recorded workspace. Use the bundled Python/reportlab/pypdf/Poppler runtime. The helpers preserve Windows long paths, embed every tracked mission file and verify attachment hashes, record coverage and rendered pages. Do not overwrite the prior mission PDF; final output is the separate Level2 report.
