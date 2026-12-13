# Release status at Cloud handover

| Item | Verified state |
| --- | --- |
| Completed local implementation | 3092f7865dbf602a2af030072d350102f91794c3 |
| GitHub dev | 9fdaad63cb84dc4c7e0a50d7da40a2bfe20d0e3a |
| Render staging | 9fdaad63cb84dc4c7e0a50d7da40a2bfe20d0e3a |
| Render deployment | dep-dcelfa8n74is738qe15g, live |
| Old migration chain plus forward purge | 89 migrations verified on isolated PostgreSQL 17, including staged checksum-variant rehearsal |
| Staging PostgreSQL | PostgreSQL 18, private, actual catalog and ledger unverified |
| Recovery | Synthetic restore passed. Live staging backup, integrity verification, isolated PostgreSQL 18 restoration and measured recovery remain pending |
| Database and external clean start | Pending verified live inventory, manifest, owner approval, fence and execution |
| Primary administrator | Synthetic preservation and credentials verified. Live identity, security dependencies and effective grants remain to be verified |
| Hosted deployment and readiness | Implementation has not deployed to staging. Direct Cloud HTTP was denied |
| Owner acceptance | Pending an actual clean staging release |

The next dependency is authorized private Render access. Use [Render staging](RENDER-STAGING.md) and the [tested read-only inventory](assets/staging-read-only-inventory.sql). Follow the [desktop next steps](NEXT-STEPS.md). Publication of the temporary source branch has no effect on the release gates.
