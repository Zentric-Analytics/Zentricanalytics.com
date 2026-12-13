import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import { describe, it } from "./offline-test-api.mjs";

const schema = fs.readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
const contract = JSON.parse(fs.readFileSync(new URL("./fixtures/schema-contract-alignment.json", import.meta.url), "utf8"));
const purgeSql = fs.readFileSync(new URL("../prisma/migrations/20261213150000_remove_retired_enterprise_architecture/migration.sql", import.meta.url), "utf8");
const droppedRelations = new Set(Array.from(
  (purgeSql.match(/DROP TABLE\n([\s\S]+?)\nRESTRICT;/)?.[1] ?? "").matchAll(/public\."([^"]+)"/g),
  match => match[1],
));
const droppedColumns = new Set(Array.from(
  purgeSql.matchAll(/ALTER TABLE public\."([^"]+)" DROP COLUMN "([^"]+)" RESTRICT;/g),
  match => `${match[1]}.${match[2]}`,
));
const readModel = (name: string) => new RegExp(`^model ${name} \\{\\r?\\n([\\s\\S]*?)^\\}`, "m").exec(schema)?.[1];
const model = (name: string) => {
  const body = readModel(name);
  assert.ok(body, `Missing model ${name}`);
  return body;
};

describe("Prisma representation preserves retained migration contracts", () => {
  for (const row of contract.records) {
    const relationDropped = droppedRelations.has(row.model);
    const fieldDropped = row.fields?.some((field: string) => droppedColumns.has(`${row.model}.${field}`));
    if (row.kind === "indexNaming" || row.kind === "foreignKeyRepresentation") {
      it(`${row.model}: reconcile ${row.name} with the forward migration`, () => {
        if (relationDropped) {
          assert.equal(readModel(row.model), undefined);
          return;
        }
        const lines = model(row.model).split("\n");
        if (fieldDropped) {
          assert.ok(!lines.some(line => line.includes(`map: "${row.name}"`)));
          return;
        }
        const fields = `[${row.fields.join(", ")}]`;
        const line = lines.find(line => line.includes(`map: "${row.name}"`));
        assert.ok(line);
        assert.ok(line.includes(fields));
        if (row.kind === "indexNaming") {
          assert.ok(line.includes(row.unique ? "@@unique" : "@@index"));
        } else {
          assert.ok(line.includes(`fields: ${fields}`));
          assert.ok(line.includes(`onDelete: ${row.onDelete}`));
          assert.ok(line.includes(`onUpdate: ${row.onUpdate}`));
        }
      });
    }
    if (row.kind === "sqlOnlyForeignKey") {
      it(`keeps historical SQL-only integrity evidence for ${row.name}`, () => {
        assert.ok(row.source.length);
        assert.ok(row.definition.startsWith("FOREIGN KEY"));
        assert.equal(row.decision, "PRESERVE_DATABASE_CONSTRAINT; not automatically expressible as an existing Prisma relation");
      });
    }
    if (row.source?.length) {
      it(`retains the source migration for ${row.name}`, () => {
        assert.ok(row.source.some((path: string) => {
          const sql = fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
          return Array.from(sql.matchAll(/"([^"]+)"/g)).some(match => match[1] === row.name || match[1].slice(0, 63) === row.name);
        }));
      });
    }
  }
  it("keeps timestamp defaults and Prisma update semantics", () => {
    for (const name of ["Offer", "EmploymentAgreement"]) {
      assert.match(model(name), /updatedAt\s+DateTime\s+@default\(now\(\)\)\s+@updatedAt/);
    }
  });
  it("requires the recruitment offer author and retains the application soft-delete lookup", () => {
    assert.match(model("HrRecruitmentOfferVersion"), /createdById\s+String\s*\r?\n/);
    assert.ok(model("JobApplication").includes('@@index([deletedAt], map: "JobApplication_deletedAt_idx")'));
  });
  it("matches every sealed historical migration digest including the original Windows line endings", () => {
    const manifest = JSON.parse(fs.readFileSync(new URL("../tools/q03-migration-validation/harness/input-manifest.json", import.meta.url), "utf8"));
    const sha256 = (bytes: Uint8Array) => crypto.createHash("sha256").update(bytes).digest("hex");
    let count = 0;
    for (const item of manifest.Files) {
      const path = item.Path.replaceAll("\\", "/");
      if (!/\/migrations\/\d/.test(path)) continue;
      const bytes = fs.readFileSync(new URL(`../${path.slice("inputs/".length)}`, import.meta.url));
      if (sha256(bytes) !== item.SHA256) {
        // Reconstruct the Windows evidence bytes from a uniformly LF checkout.
        // The authoritative digest stays unchanged and any content change still fails.
        assert.ok(!bytes.includes(13), `Unexpected mixed newlines in ${path}`);
        const windows = Buffer.from(bytes.toString("utf8").replaceAll("\n", "\r\n"), "utf8");
        assert.equal(sha256(windows), item.SHA256, path);
      }
      count++;
    }
    assert.equal(count, 68);
  });
});
