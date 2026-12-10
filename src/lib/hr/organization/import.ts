import { z } from "zod";
import { gradeFields, jobFamilyFields, legalEntityFields } from "./record-input";

export const organizationImportKind = z.enum(["legal-entity", "job-family", "grade"]);
export type OrganizationImportKind = z.infer<typeof organizationImportKind>;

const importInput = z.discriminatedUnion("kind", [
  legalEntityFields.extend({ kind: z.literal("legal-entity") }),
  jobFamilyFields.extend({ kind: z.literal("job-family") }),
  gradeFields.extend({ kind: z.literal("grade") }),
]);

export function parseImportRow(kind: OrganizationImportKind, rowNumber: number, payload: Record<string, string>, errors: string[] = []) {
  const parsed = importInput.safeParse({ ...payload, kind });
  const issues = parsed.success ? errors : [...errors, ...parsed.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`)];
  return { rowNumber, payload, valid: issues.length === 0, errors: issues, normalized: parsed.success ? parsed.data : undefined };
}

export type OrganizationImportRow = ReturnType<typeof parseImportRow>;

export class OrganizationImportFormatError extends Error {}

function csvRecords(text: string) {
  const rows: { line: number; values: string[] }[] = [];
  let values: string[] = [];
  let value = "";
  let quote = false;
  let closedQuote = false;
  let line = 1;
  let startLine = 1;
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n") + "\n";
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quote) {
      if (char === '"' && source[index + 1] === '"') { value += '"'; index++; }
      else if (char === '"') { quote = false; closedQuote = true; }
      else { value += char; if (char === "\n") line++; }
      continue;
    }
    if (char === "," || char === "\n") {
      values.push(value.trim());
      value = "";
      closedQuote = false;
      if (char === "\n") {
        if (values.length > 1 || values[0]) rows.push({ line: startLine, values });
        if (rows.length > 5001) throw new OrganizationImportFormatError("CSV imports are limited to 5,000 rows.");
        values = [];
        startLine = ++line;
      }
    } else if (char === '"' && !value.trim() && !closedQuote) {
      quote = true;
    } else if (char === '"' || (closedQuote && char.trim())) {
      throw new OrganizationImportFormatError(`Unexpected character after or inside a quoted field on line ${line}.`);
    } else {
      value += char;
    }
  }
  if (quote) throw new OrganizationImportFormatError(`Unclosed quoted field on line ${startLine}.`);
  return rows;
}

export function parseOrganizationCsv(kind: OrganizationImportKind, text: string) {
  const [header, ...rows] = csvRecords(text);
  if (!header || !rows.length) throw new OrganizationImportFormatError("CSV must contain a header and at least one data row.");
  const fields = header.values;
  if (fields.some(field => !field) || new Set(fields).size !== fields.length) {
    throw new OrganizationImportFormatError("CSV header names must be nonempty and unique.");
  }
  return rows.map(({ line, values }) => parseImportRow(
    kind, line, Object.fromEntries(fields.map((field, index) => [field, values[index] ?? ""])),
    values.length !== fields.length ? ["This row has a different number of columns than the header."] : [],
  ));
}

export function csvCell(value: unknown) {
  const text = value === null || value === undefined ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}
