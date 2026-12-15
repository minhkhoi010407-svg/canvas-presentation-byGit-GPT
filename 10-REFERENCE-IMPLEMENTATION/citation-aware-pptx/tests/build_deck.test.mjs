import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { buildDeck, createPackage, DeckError, validatePlan } from "../build_deck.mjs";

const directory = path.dirname(fileURLToPath(import.meta.url));
const demoPath = path.join(directory, "..", "examples", "demo-deck.json");
const demo = JSON.parse(fs.readFileSync(demoPath, "utf8"));

function readZip(filePath) {
  const buffer = fs.readFileSync(filePath);
  const entries = new Map();
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034B50) {
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const uncompressedSize = buffer.readUInt32LE(offset + 22);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buffer.toString("utf8", nameStart, nameStart + nameLength);
    const dataStart = nameStart + nameLength + extraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    const content = method === 8 ? inflateRawSync(compressed) : compressed;
    assert.equal(content.length, uncompressedSize, `unexpected expanded size for ${name}`);
    entries.set(name, content.toString("utf8"));
    offset = dataStart + compressedSize;
  }
  assert.equal(buffer.readUInt32LE(offset), 0x02014B50, "missing ZIP central directory");
  const endRecord = buffer.length - 22;
  assert.equal(buffer.readUInt32LE(endRecord), 0x06054B50, "missing ZIP end record");
  assert.equal(buffer.readUInt16LE(endRecord + 10), entries.size, "ZIP entry count mismatch");
  return entries;
}

test("validates the example's citations and slide sequence", () => {
  const plan = validatePlan(demo);
  assert.equal(plan.slides.length, 4);
  assert.equal(plan.claims.size, 2);
});

test("rejects a claim with a dangling source ID", () => {
  const plan = structuredClone(demo);
  plan.claims[0].source_id = "missing";
  assert.throws(() => validatePlan(plan), /unknown source_id/);
});

test("rejects an unreferenced claim", () => {
  const plan = structuredClone(demo);
  plan.slides[1].claim_ids = [];
  plan.slides[2].claim_ids = ["claim-one-point"];
  assert.throws(() => validatePlan(plan), /not referenced/);
});

test("rejects HTTP source links", () => {
  const plan = structuredClone(demo);
  plan.sources[0].url = "http://example.org/source";
  assert.throws(() => validatePlan(plan), /HTTPS/);
});

test("rejects an invalid cover slide position", () => {
  const plan = structuredClone(demo);
  plan.slides[0].type = "statement";
  assert.throws(() => validatePlan(plan), /first slide/);
});

test("exports editable text shapes and citations in a valid ZIP package", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "citation-pptx-"));
  try {
    const output = path.join(temp, "demo.pptx");
    buildDeck(demo, output);
    const parts = readZip(output);
    const slideNames = [...parts.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
    assert.equal(slideNames.length, 4);
    const slide = parts.get("ppt/slides/slide3.xml");
    assert.match(slide, /One slide, one clear point/);
    assert.match(slide, /ENGINE_ARCHITECTURE\.md/);
    assert.ok((slide.match(/<p:sp>/g) ?? []).length >= 5);
    assert.doesNotMatch(slide, /<p:pic>/);
    assert.match(parts.get("ppt/presentation.xml"), /<p:sldMasterIdLst>/);
    assert.match(parts.get("ppt/presentation.xml"), /<p:sldIdLst>/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("starter ZIP contains only the five intended files", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "citation-pptx-"));
  try {
    const output = path.join(temp, "canvas-repo-Git-comp.zip");
    createPackage(output);
    const names = [...readZip(output).keys()].sort();
    assert.deepEqual(names, [
      "citation-aware-pptx/README.md",
      "citation-aware-pptx/THIRD_PARTY_NOTICES.md",
      "citation-aware-pptx/build_deck.mjs",
      "citation-aware-pptx/examples/demo-deck.json",
      "citation-aware-pptx/tests/build_deck.test.mjs",
    ]);
    assert.ok(!names.some((name) => name.includes("node_modules") || name.endsWith(".pptx")));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("reports user-facing validation errors without dependency failures", () => {
  assert.throws(() => validatePlan(null), DeckError);
});
