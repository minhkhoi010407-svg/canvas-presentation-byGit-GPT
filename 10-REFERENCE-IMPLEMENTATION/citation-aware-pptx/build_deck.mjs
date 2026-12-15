#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const EMU = 914400;
const WIDTH = 12192000;
const HEIGHT = 6858000;
const PACKAGE_FILES = [
  "README.md",
  "THIRD_PARTY_NOTICES.md",
  "build_deck.mjs",
  "examples/demo-deck.json",
  "tests/build_deck.test.mjs",
];
const NS = {
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  p: "http://schemas.openxmlformats.org/presentationml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
};

export class DeckError extends Error {}

function requireText(value, label, maxLength) {
  if (typeof value !== "string" || !value.trim()) {
    throw new DeckError(`${label} must be a non-empty string`);
  }
  const text = value.trim();
  if (text.length > maxLength) throw new DeckError(`${label} must be at most ${maxLength} characters`);
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text)) {
    throw new DeckError(`${label} contains an unsupported control character`);
  }
  return text;
}

function indexUnique(items, key, label) {
  if (!Array.isArray(items)) throw new DeckError(`${label} must be an array`);
  const indexed = new Map();
  items.forEach((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new DeckError(`${label}[${index}] must be an object`);
    }
    const id = requireText(item[key], `${label}[${index}].${key}`, 80);
    if (indexed.has(id)) throw new DeckError(`Duplicate ${key}: ${id}`);
    indexed.set(id, item);
  });
  return indexed;
}

export function validatePlan(plan) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    throw new DeckError("Deck plan must be a JSON object");
  }
  const title = requireText(plan.title, "title", 120);
  const audience = requireText(plan.audience, "audience", 160);
  const sources = indexUnique(plan.sources, "source_id", "sources");
  const claims = indexUnique(plan.claims, "claim_id", "claims");
  if (claims.size > 100) throw new DeckError("claims may contain at most 100 entries");
  if (!Array.isArray(plan.slides) || !plan.slides.length) {
    throw new DeckError("slides must be a non-empty array");
  }
  if (plan.slides.length > 30) throw new DeckError("slides may contain at most 30 entries");

  for (const [sourceId, source] of sources) {
    requireText(source.title, `source ${sourceId}.title`, 200);
    const urlText = requireText(source.url, `source ${sourceId}.url`, 2048);
    let url;
    try {
      url = new URL(urlText);
    } catch {
      throw new DeckError(`source ${sourceId}.url must be an absolute HTTPS URL`);
    }
    if (url.protocol !== "https:" || !url.hostname) {
      throw new DeckError(`source ${sourceId}.url must be an absolute HTTPS URL`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(requireText(source.accessed, `source ${sourceId}.accessed`, 32))) {
      throw new DeckError(`source ${sourceId}.accessed must use YYYY-MM-DD`);
    }
    requireText(source.support, `source ${sourceId}.support`, 1000);
  }

  for (const [claimId, claim] of claims) {
    requireText(claim.text, `claim ${claimId}.text`, 500);
    const sourceId = requireText(claim.source_id, `claim ${claimId}.source_id`, 80);
    if (!sources.has(sourceId)) throw new DeckError(`claim ${claimId} references unknown source_id: ${sourceId}`);
  }

  if (plan.theme !== undefined && (!plan.theme || typeof plan.theme !== "object" || Array.isArray(plan.theme))) {
    throw new DeckError("theme must be an object");
  }
  const theme = { ink: "10283F", paper: "F6F4EF", accent: "16A6A1", ...(plan.theme ?? {}) };
  for (const token of ["ink", "paper", "accent"]) {
    if (typeof theme[token] !== "string" || !/^[0-9A-Fa-f]{6}$/.test(theme[token])) {
      throw new DeckError(`theme.${token} must be a six-digit hex color`);
    }
    theme[token] = theme[token].toUpperCase();
  }

  const slideIds = new Set();
  const referencedClaims = new Set();
  const slides = plan.slides.map((slide, index) => {
    if (!slide || typeof slide !== "object" || Array.isArray(slide)) {
      throw new DeckError(`slides[${index}] must be an object`);
    }
    const slideId = requireText(slide.slide_id, `slides[${index}].slide_id`, 80);
    if (slideIds.has(slideId)) throw new DeckError(`Duplicate slide_id: ${slideId}`);
    slideIds.add(slideId);
    const type = slide.type;
    if (!["title", "statement", "evidence", "closing"].includes(type)) {
      throw new DeckError(`slides[${index}].type must be title, statement, evidence, or closing`);
    }
    if (index === 0 && type !== "title") throw new DeckError("The first slide must have type 'title'");
    if (index > 0 && type === "title") throw new DeckError("Only the first slide may have type 'title'");
    if (index === plan.slides.length - 1 && plan.slides.length > 1 && type !== "closing") {
      throw new DeckError("The last slide must have type 'closing'");
    }
    if (index < plan.slides.length - 1 && type === "closing") {
      throw new DeckError("Only the last slide may have type 'closing'");
    }
    const claimIds = slide.claim_ids ?? [];
    if (!Array.isArray(claimIds) || claimIds.length > 5) {
      throw new DeckError(`slide ${slideId}.claim_ids must be an array of at most 5 IDs`);
    }
    const uniqueClaims = new Set();
    for (const claimId of claimIds) {
      if (typeof claimId !== "string" || !claims.has(claimId)) {
        throw new DeckError(`slide ${slideId} references unknown claim_id: ${claimId}`);
      }
      if (uniqueClaims.has(claimId)) throw new DeckError(`slide ${slideId}.claim_ids contains duplicates`);
      uniqueClaims.add(claimId);
      referencedClaims.add(claimId);
    }
    return {
      slide_id: slideId,
      type,
      title: requireText(slide.title, `slide ${slideId}.title`, 100),
      takeaway: requireText(slide.takeaway, `slide ${slideId}.takeaway`, 500),
      claim_ids: [...claimIds],
    };
  });

  const orphaned = [...claims.keys()].filter((claimId) => !referencedClaims.has(claimId));
  if (orphaned.length) throw new DeckError(`Claims are not referenced by any slide: ${orphaned.join(", ")}`);
  return { title, audience, sources, claims, slides, theme };
}

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function emu(inches) {
  return Math.round(inches * EMU);
}

function textParagraph(line, color, size, bold, align = "l") {
  return `<a:p><a:pPr algn="${align}" marL="0" indent="0"><a:buNone/></a:pPr><a:r><a:rPr lang="en-US" sz="${size * 100}" b="${bold ? 1 : 0}" dirty="0"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="Aptos"/><a:ea typeface="Aptos"/><a:cs typeface="Aptos"/></a:rPr><a:t xml:space="preserve">${xmlEscape(line)}</a:t></a:r><a:endParaRPr lang="en-US" sz="${size * 100}"/></a:p>`;
}

function shape(id, name, x, y, width, height, fill, text = null, options = {}) {
  const { color = "10283F", size = 18, bold = false, align = "l" } = options;
  const xfrm = `<a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(width)}" cy="${emu(height)}"/></a:xfrm>`;
  const geometry = `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`;
  const fillXml = fill ? `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : "<a:noFill/>";
  const properties = `<p:spPr>${xfrm}${geometry}${fillXml}<a:ln><a:noFill/></a:ln></p:spPr>`;
  const nonVisual = `<p:nvSpPr><p:cNvPr id="${id}" name="${xmlEscape(name)}"/><p:cNvSpPr txBox="${text === null ? 0 : 1}"/><p:nvPr/></p:nvSpPr>`;
  const textBody = text === null
    ? ""
    : `<p:txBody><a:bodyPr wrap="square" anchor="${align === "ctr" ? "ctr" : "t"}" lIns="120000" tIns="90000" rIns="120000" bIns="90000"/><a:lstStyle/>${text.split(/\r?\n/).map((line) => textParagraph(line, color, size, bold, align)).join("")}</p:txBody>`;
  return `<p:sp>${nonVisual}${properties}${textBody}</p:sp>`;
}

function shapeTree(shapes) {
  return `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes.join("")}</p:spTree>`;
}

function wrappedCitation(text, width = 145) {
  const words = text.split(/\s+/);
  const lines = [];
  let line = "";
  for (const word of words) {
    if (line && `${line} ${word}`.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function citationsFor(slide, plan) {
  if (!slide.claim_ids.length) return "";
  const lines = ["Sources:"];
  slide.claim_ids.forEach((claimId, index) => {
    const claim = plan.claims.get(claimId);
    const source = plan.sources.get(claim.source_id);
    const citation = `[${index + 1}] ${source.title} - ${source.url} (accessed: ${source.accessed})`;
    lines.push(...wrappedCitation(citation));
  });
  return lines.join("\n");
}

function slideXml(slide, slideIndex, plan) {
  const { ink, paper, accent } = plan.theme;
  const isCover = slide.type === "title";
  const bg = isCover ? ink : paper;
  const foreground = isCover ? paper : ink;
  const shapes = [];
  if (isCover) {
    shapes.push(shape(2, "Accent bar", 0, 0, 0.22, 7.5, accent));
    shapes.push(shape(3, "Kicker", 0.85, 0.85, 11.6, 0.45, null, "SOURCE-LED PRESENTATION", { color: accent, size: 12, bold: true }));
    shapes.push(shape(4, "Deck title", 0.85, 1.65, 11.4, 2, null, plan.title, { color: paper, size: 36, bold: true }));
    shapes.push(shape(5, "Audience", 0.9, 4.65, 10.8, 0.9, null, `Prepared for ${plan.audience}`, { color: paper, size: 18 }));
    shapes.push(shape(6, "Slide title", 0.9, 6.55, 10.8, 0.45, null, slide.title, { color: accent, size: 12, bold: true }));
  } else {
    shapes.push(shape(2, "Accent bar", 0.72, 0.62, 0.12, 0.55, accent));
    shapes.push(shape(3, "Slide title", 1.02, 0.58, 11.3, 0.75, null, slide.title, { color: ink, size: 26, bold: true }));
    shapes.push(shape(4, "Slide number", 11.8, 7.05, 0.8, 0.25, null, String(slideIndex).padStart(2, "0"), { color: ink, size: 9, align: "r" }));
    const claims = slide.claim_ids.map((claimId) => plan.claims.get(claimId));
    const sourceText = citationsFor(slide, plan);
    const sourceHeight = sourceText ? Math.min(1.35, 0.38 + 0.18 * (sourceText.match(/\n/g)?.length ?? 0)) : 0;
    const contentBottom = 6.5 - sourceHeight;
    if (slide.type === "evidence" && claims.length) {
      shapes.push(shape(5, "Takeaway", 1.02, 1.48, 11.25, 0.9, null, slide.takeaway, { color: ink, size: 18, bold: true }));
      const gap = 0.16;
      const available = Math.max(1.2, contentBottom - 2.55);
      const cardHeight = Math.min(1, (available - gap * (claims.length - 1)) / claims.length);
      claims.forEach((claim, index) => {
        const y = 2.55 + index * (cardHeight + gap);
        shapes.push(shape(10 + index * 2, `Evidence card ${index + 1}`, 1.02, y, 11.25, cardHeight, "FFFFFF"));
        shapes.push(shape(11 + index * 2, `Claim ${index + 1}`, 1.2, y + 0.04, 10.9, cardHeight - 0.08, null, `[${index + 1}] ${claim.text}`, { color: ink, size: 15 }));
      });
    } else {
      shapes.push(shape(5, "Takeaway", 1.02, 1.75, 11.25, Math.max(1.6, contentBottom - 2.2), "FFFFFF", slide.takeaway, { color: ink, size: 24, bold: true }));
      if (claims.length) {
        const lines = claims.map((claim, index) => `[${index + 1}] ${claim.text}`).join("\n");
        shapes.push(shape(6, "Evidence", 1.2, 4.15, 10.8, Math.max(0.7, contentBottom - 4.25), null, lines, { color: ink, size: 14 }));
      }
    }
    if (sourceText) {
      shapes.push(shape(30, "Citations", 1.02, 6.45 - sourceHeight, 11.25, sourceHeight, null, sourceText, { color: "425466", size: 7 }));
    }
  }
  const common = `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}" showMasterSp="1"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bg}"/></a:solidFill></p:bgPr></p:bg>${shapeTree(shapes)}</p:cSld>${common}</p:sld>`;
}

function relationship(id, type, target) {
  return `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
}

function createXmlParts(plan) {
  const slideOverrides = plan.slides.map((_, index) =>
    `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
  ).join("");
  const parts = new Map();
  parts.set("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>${slideOverrides}</Types>`);
  parts.set("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship("rId1", "officeDocument", "ppt/presentation.xml")}${relationship("rId2", "metadata/core-properties", "docProps/core.xml")}${relationship("rId3", "extended-properties", "docProps/app.xml")}</Relationships>`);
  const masterIds = `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>`;
  const slideIds = `<p:sldIdLst>${plan.slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`).join("")}</p:sldIdLst>`;
  parts.set("ppt/presentation.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}">${masterIds}${slideIds}<p:sldSz cx="${WIDTH}" cy="${HEIGHT}" type="wide"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
  parts.set("ppt/_rels/presentation.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship("rId1", "slideMaster", "slideMasters/slideMaster1.xml")}${plan.slides.map((_, index) => relationship(`rId${index + 2}`, "slide", `slides/slide${index + 1}.xml`)).join("")}</Relationships>`);
  parts.set("ppt/slideMasters/slideMaster1.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"><p:cSld>${shapeTree([])}</p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="1" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`);
  parts.set("ppt/slideMasters/_rels/slideMaster1.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml")}${relationship("rId2", "theme", "../theme/theme1.xml")}</Relationships>`);
  parts.set("ppt/slideLayouts/slideLayout1.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}" type="blank" preserve="1"><p:cSld>${shapeTree([])}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
  parts.set("ppt/slideLayouts/_rels/slideLayout1.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship("rId1", "slideMaster", "../slideMasters/slideMaster1.xml")}</Relationships>`);
  const colorScheme = [
    ["dk1", plan.theme.ink], ["lt1", "FFFFFF"], ["dk2", "44546A"], ["lt2", plan.theme.paper],
    ["accent1", plan.theme.accent], ["accent2", "F4B942"], ["accent3", "4F8A8B"], ["accent4", "D66B5D"],
    ["accent5", "6B7A8F"], ["accent6", "93A8AC"], ["hlink", "0563C1"], ["folHlink", "0563C1"],
  ].map(([name, value]) => `<a:${name}><a:srgbClr val="${value}"/></a:${name}>`).join("");
  const fonts = `<a:latin typeface="Aptos"/><a:ea typeface="Aptos"/><a:cs typeface="Aptos"/>`;
  parts.set("ppt/theme/theme1.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="${NS.a}" name="Source-led editorial"><a:themeElements><a:clrScheme name="Source-led">${colorScheme}</a:clrScheme><a:fontScheme name="Aptos"><a:majorFont>${fonts}</a:majorFont><a:minorFont>${fonts}</a:minorFont></a:fontScheme><a:fmtScheme name="Source-led"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`);
  plan.slides.forEach((slide, index) => {
    const number = index + 1;
    parts.set(`ppt/slides/slide${number}.xml`, slideXml(slide, number, plan));
    parts.set(`ppt/slides/_rels/slide${number}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml")}</Relationships>`);
  });
  parts.set("docProps/core.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xmlEscape(plan.title)}</dc:title><dc:creator>Citation-aware PPTX starter</dc:creator></cp:coreProperties>`);
  parts.set("docProps/app.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Citation-aware PPTX starter</Application><PresentationFormat>On-screen Show (16:9)</PresentationFormat></Properties>`);
  return parts;
}

function crc32(buffer) {
  let crc = 0xFFFFFFFF;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xEDB88320 : 0);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function zipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  const entryCount = Array.isArray(entries) ? entries.length : entries.size;
  let offset = 0;
  const dosTime = 0;
  const dosDate = (1 << 5) | 1;
  for (const [name, content] of entries) {
    const nameBytes = Buffer.from(name, "utf8");
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const compressed = deflateRawSync(data);
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034B50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBytes, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014B50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + compressed.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054B50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entryCount, 8);
  end.writeUInt16LE(entryCount, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

export function buildDeck(plan, outputPath) {
  const validated = validatePlan(plan);
  const data = zipBuffer(createXmlParts(validated));
  fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
  fs.writeFileSync(outputPath, data);
}

export function createPackage(outputPath) {
  const entries = PACKAGE_FILES.map((relative) => {
    const source = path.join(ROOT, relative);
    if (!fs.statSync(source).isFile()) throw new DeckError(`Cannot package missing file: ${source}`);
    return [`citation-aware-pptx/${relative}`, fs.readFileSync(source)];
  });
  fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
  fs.writeFileSync(outputPath, zipBuffer(entries));
}

function readPlanFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) throw new DeckError(`Invalid JSON: ${error.message}`);
    if (error.code === "ENOENT") throw new DeckError(`Cannot read plan: ${filePath}`);
    throw error;
  }
}

function loadPlan(filePath) {
  return validatePlan(readPlanFile(filePath));
}

function usage() {
  return [
    "Usage:",
    "  node build_deck.mjs validate <plan.json>",
    "  node build_deck.mjs build <plan.json> --output <deck.pptx>",
    "  node build_deck.mjs package --output <starter.zip>",
  ].join("\n");
}

function getOutput(args) {
  const index = args.indexOf("--output");
  if (index === -1 || !args[index + 1]) throw new DeckError("--output <path> is required");
  return args[index + 1];
}

function main(args) {
  const [command, ...rest] = args;
  try {
    if (command === "validate" && rest[0]) {
      const plan = loadPlan(rest[0]);
      console.log(`Plan valid: ${plan.slides.length} slides, ${plan.claims.size} claims, ${plan.sources.size} sources.`);
      return 0;
    }
    if (command === "build" && rest[0]) {
      buildDeck(readPlanFile(rest[0]), getOutput(rest));
      console.log(`Editable PPTX written: ${getOutput(rest)}`);
      return 0;
    }
    if (command === "package") {
      createPackage(getOutput(rest));
      console.log(`Starter ZIP written: ${getOutput(rest)}`);
      return 0;
    }
    console.error(usage());
    return 2;
  } catch (error) {
    console.error(`Error: ${error.message}`);
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
