import { describe, expect, it } from "vitest";
import { canonicalSourceBytes } from "../scripts/hr-release-provenance.mjs";

describe("release source byte canonicalization", () => {
  it("treats Windows and Linux UTF-8 text line endings as the same source", () => {
    const windows = Buffer.from("alpha\r\nbeta\r\n", "utf8");
    const linux = Buffer.from("alpha\nbeta\n", "utf8");
    expect(canonicalSourceBytes(windows)).toEqual(linux);
    expect(canonicalSourceBytes(linux)).toEqual(linux);
  });

  it("preserves binary source bytes exactly", () => {
    const binary = Buffer.from([0, 13, 10, 255, 128]);
    expect(canonicalSourceBytes(binary)).toEqual(binary);
  });
});
