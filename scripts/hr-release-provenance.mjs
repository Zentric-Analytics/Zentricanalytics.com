import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readReleaseMigrations } from "./hr-migration-ledger.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const inputDirectories = ["prisma", "public", "scripts", "src"];
const inputFiles = ["next.config.mjs", "package.json", "postcss.config.js", "render.yaml", "render.production.example.yaml", "tsconfig.json", "yarn.lock"];

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

export function canonicalSourceBytes(bytes) {
  // Git stores text blobs with LF, while Windows checkouts may expose CRLF.
  // Normalize valid UTF-8 text only; binary assets remain byte-exact.
  const text = bytes.toString("utf8");
  if (Buffer.from(text, "utf8").equals(bytes)) return Buffer.from(text.replaceAll("\r\n", "\n"), "utf8");
  return bytes;
}

async function filesUnder(directory) {
  const files = [];
  if (!(await lstat(join(root, directory))).isDirectory()) throw new Error("Release source requires a regular directory.");
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const name = `${directory}/${entry.name}`;
    if (entry.isDirectory()) files.push(...await filesUnder(name));
    else if (entry.isFile()) files.push(name);
    else throw new Error("Release source includes an unsupported file entry.");
  }
  return files;
}

export async function readReleaseProvenance() {
  const files = [...inputFiles, ...(await Promise.all(inputDirectories.map(filesUnder))).flat()].sort();
  const manifest = createHash("sha256");
  for (const file of files) {
    const location = join(root, file);
    if (!(await lstat(location)).isFile()) throw new Error("Release source requires a regular file.");
    const checksum = sha256(canonicalSourceBytes(await readFile(location)));
    manifest.update(JSON.stringify([file, checksum]) + "\n");
  }
  const migrations = await readReleaseMigrations();
  return {
    manifestSha256: manifest.digest("hex"),
    fileCount: files.length,
    migrationCount: migrations.length,
    migrations,
  };
}

export function assertApprovedReleaseProvenance(env, provenance) {
  const expectedRef = String(env.HR_RELEASE_SOURCE_SHA ?? "").trim().toLowerCase();
  const gitRef = String(env.RENDER_GIT_COMMIT ?? "").trim().toLowerCase();
  const buildRef = String(env.HR_BUILD_SOURCE_SHA ?? "").trim().toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(expectedRef) || !(gitRef || buildRef) ||
      (gitRef && expectedRef !== gitRef) || (buildRef && expectedRef !== buildRef)) {
    throw new Error("Release source revision does not match the approved revision.");
  }
  const expectedDigest = String(env.HR_RELEASE_MANIFEST_SHA256 ?? "").trim().toLowerCase();
  if (expectedDigest !== provenance.manifestSha256) {
    throw new Error("Release source manifest does not match the approved artifact.");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.info(JSON.stringify(await readReleaseProvenance(), null, 2));
  } catch {
    console.error("BLOCKED release source provenance could not be validated.");
    process.exitCode = 1;
  }
}
