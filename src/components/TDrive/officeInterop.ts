// Lightweight zero-dependency OOXML (.docx / .xlsx) import & export helpers

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildZipBlob(
  files: Array<{ name: string; content: string }>,
  mimeType: string
): Blob {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const data = enc.encode(f.content);
    const crc = crc32(data);

    const lh = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(lh);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8
    lv.setUint16(8, 0, true); // store
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    new Uint8Array(lh, 30).set(nameBytes);

    localParts.push(new Uint8Array(lh), data);

    const ch = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(ch);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    new Uint8Array(ch, 46).set(nameBytes);
    centralParts.push(new Uint8Array(ch));

    offset += 30 + nameBytes.length + data.length;
  }

  let centralLen = 0;
  for (const cp of centralParts) centralLen += cp.length;

  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralLen, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob(
    [...localParts, ...centralParts, new Uint8Array(eocd)] as unknown as BlobPart[],
    { type: mimeType }
  );
}

async function readZipTextEntries(
  buf: ArrayBuffer
): Promise<Record<string, string>> {
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  const dec = new TextDecoder("utf-8", { fatal: false });
  const entries: Record<string, string> = {};
  let pos = 0;

  const MAX_ENTRIES = 100;
  const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
  let entryCount = 0;
  let totalDecodedBytes = 0;

  while (pos + 30 <= bytes.length && entryCount < MAX_ENTRIES) {
    const sig = view.getUint32(pos, true);
    if (sig !== 0x04034b50) break;
    const flags = view.getUint16(pos + 6, true);
    const method = view.getUint16(pos + 8, true);
    let compSize = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const nameStart = pos + 30;
    const dataStart = nameStart + nameLen + extraLen;
    if (dataStart > bytes.length) break;
    const name = dec.decode(bytes.subarray(nameStart, nameStart + nameLen));

    if ((flags & 0x08) !== 0 && compSize === 0) {
      // Fallback: locate next PK header
      let scan = dataStart;
      while (scan + 4 <= bytes.length) {
        if (
          bytes[scan] === 0x50 &&
          bytes[scan + 1] === 0x4b &&
          (bytes[scan + 2] === 0x03 || bytes[scan + 2] === 0x01 || bytes[scan + 2] === 0x07)
        ) {
          break;
        }
        scan++;
      }
      compSize = Math.max(0, scan - dataStart);
    }

    const slice = bytes.subarray(dataStart, Math.min(bytes.length, dataStart + compSize));
    if (name.endsWith(".xml") || name.endsWith(".rels")) {
      entryCount++;
      if (method === 0) {
        if (
          slice.length > MAX_ENTRY_BYTES ||
          totalDecodedBytes + slice.length > MAX_TOTAL_BYTES
        ) {
          throw new Error("Office archive exceeded safe extraction size limits.");
        }
        totalDecodedBytes += slice.length;
        entries[name] = dec.decode(slice);
      } else if (method === 8 && typeof DecompressionStream !== "undefined") {
        try {
          const ds = new DecompressionStream("deflate-raw");
          const reader = new Blob([slice.slice().buffer])
            .stream()
            .pipeThrough(ds)
            .getReader();
          const chunks: Uint8Array[] = [];
          let entryLen = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            entryLen += value.length;
            totalDecodedBytes += value.length;
            if (entryLen > MAX_ENTRY_BYTES || totalDecodedBytes > MAX_TOTAL_BYTES) {
              await reader.cancel();
              throw new Error("Office archive exceeded safe decompression size limits.");
            }
            chunks.push(value);
          }
          const merged = new Uint8Array(entryLen);
          let off = 0;
          for (const ch of chunks) {
            merged.set(ch, off);
            off += ch.length;
          }
          entries[name] = dec.decode(merged);
        } catch (err) {
          if (err instanceof Error && err.message.includes("safe decompression")) {
            throw err;
          }
          // ignore malformed entry
        }
      }
    }
    pos = dataStart + compSize;
    if ((flags & 0x08) !== 0 && view.getUint32(pos, true) === 0x08074b50) {
      pos += 16;
    }
  }
  return entries;
}

export function exportDocxBlob(markdownText: string): Blob {
  const paras = markdownText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const clean = line.replace(/^#{1,6}\s+/, "");
      return `<w:p><w:r><w:t xml:space="preserve">${escapeXml(clean)}</w:t></w:r></w:p>`;
    })
    .join("");

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${paras}<w:sectPr/></w:body>
</w:document>`;

  return buildZipBlob(
    [
      { name: "[Content_Types].xml", content: contentTypes },
      { name: "_rels/.rels", content: rels },
      { name: "word/document.xml", content: documentXml },
    ],
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  );
}

export async function importDocxFile(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const entries = await readZipTextEntries(buf);
  const xml = entries["word/document.xml"];
  if (!xml) throw new Error("Missing word/document.xml inside .docx");
  const parser = new DOMParser();
  const doc = parser.parseFromString(xml, "application/xml");
  const ps = Array.from(doc.getElementsByTagName("w:p"));
  return ps.map((p) => p.textContent || "").join("\n");
}

export function exportXlsxBlob(
  cells: Record<string, string>,
  cols: number,
  rows: number
): Blob {
  const rowXmls: string[] = [];
  for (let r = 1; r <= rows; r++) {
    const cellXmls: string[] = [];
    for (let c = 0; c < cols; c++) {
      const ref = `${String.fromCharCode(65 + c)}${r}`;
      const val = cells[ref];
      if (!val) continue;
      const num = Number(val);
      if (!Number.isNaN(num) && val.trim() !== "" && !val.startsWith("=")) {
        cellXmls.push(`<c r="${ref}"><v>${num}</v></c>`);
      } else {
        cellXmls.push(
          `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(val)}</t></is></c>`
        );
      }
    }
    if (cellXmls.length > 0) {
      rowXmls.push(`<row r="${r}">${cellXmls.join("")}</row>`);
    }
  }

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowXmls.join("")}</sheetData>
</worksheet>`;

  return buildZipBlob(
    [
      { name: "[Content_Types].xml", content: contentTypes },
      { name: "_rels/.rels", content: rels },
      { name: "xl/workbook.xml", content: workbook },
      { name: "xl/_rels/workbook.xml.rels", content: wbRels },
      { name: "xl/worksheets/sheet1.xml", content: sheetXml },
    ],
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
}

export async function importXlsxFile(
  file: File
): Promise<{ cells: Record<string, string>; cols: number; rows: number }> {
  const buf = await file.arrayBuffer();
  const entries = await readZipTextEntries(buf);
  const sheetXml = entries["xl/worksheets/sheet1.xml"];
  if (!sheetXml) throw new Error("Missing xl/worksheets/sheet1.xml inside .xlsx");
  const parser = new DOMParser();
  const sharedStrings: string[] = [];
  if (entries["xl/sharedStrings.xml"]) {
    const sDoc = parser.parseFromString(entries["xl/sharedStrings.xml"], "application/xml");
    for (const si of Array.from(sDoc.getElementsByTagName("si"))) {
      sharedStrings.push(si.textContent || "");
    }
  }
  const doc = parser.parseFromString(sheetXml, "application/xml");
  const cells: Record<string, string> = {};
  let maxRow = 25;
  let maxCol = 10;
  for (const c of Array.from(doc.getElementsByTagName("c"))) {
    const ref = c.getAttribute("r") || "";
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    if (!m) continue;
    const colIdx = m[1].charCodeAt(0) - 65 + 1;
    const rowIdx = Number(m[2]);
    if (colIdx > maxCol) maxCol = Math.min(26, colIdx);
    if (rowIdx > maxRow) maxRow = Math.min(200, rowIdx + 5);
    const t = c.getAttribute("t");
    if (t === "s") {
      const idx = Number(c.getElementsByTagName("v")[0]?.textContent || -1);
      if (idx >= 0 && idx < sharedStrings.length) cells[ref] = sharedStrings[idx];
    } else if (t === "inlineStr") {
      cells[ref] = c.getElementsByTagName("is")[0]?.textContent || "";
    } else {
      const v = c.getElementsByTagName("v")[0]?.textContent;
      if (v !== undefined && v !== null) cells[ref] = v;
    }
  }
  return { cells, cols: maxCol, rows: maxRow };
}

export interface PptxSlideInput {
  title: string;
  body: string;
  notes?: string;
}

export function exportSlidesToPptxBlob(slides: PptxSlideInput[]): Blob {
  const safeSlides = slides.length ? slides : [{ title: "Presentation", body: "" }];
  const slideOverrides = safeSlides
    .map(
      (_, i) =>
        `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    )
    .join("");
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  ${slideOverrides}
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`;
  const sldIds = safeSlides
    .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`)
    .join("");
  const presentation = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>${sldIds}</p:sldIdLst>
  <p:sldSz cx="9144000" cy="6858000" type="screen4x3"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`;
  const presRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${safeSlides
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`
    )
    .join("")}
</Relationships>`;

  const entries: Array<{ name: string; content: string }> = [
    { name: "[Content_Types].xml", content: contentTypes },
    { name: "_rels/.rels", content: rels },
    { name: "ppt/presentation.xml", content: presentation },
    { name: "ppt/_rels/presentation.xml.rels", content: presRels },
  ];

  safeSlides.forEach((s, i) => {
    const bodyParas = (s.body || "")
      .split(/\r?\n/)
      .map(
        (line) =>
          `<a:p><a:r><a:rPr lang="en-US" sz="2000"/><a:t>${escapeXml(line)}</a:t></a:r></a:p>`
      )
      .join("");
    const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="8229600" cy="1143000"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="3200" b="1"/><a:t>${escapeXml(s.title)}</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="457200" y="1828800"/><a:ext cx="8229600" cy="4114800"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/>${bodyParas}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`;
    entries.push({ name: `ppt/slides/slide${i + 1}.xml`, content: slideXml });
  });

  return buildZipBlob(
    entries,
    "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  );
}

export async function importPptxFile(file: File): Promise<PptxSlideInput[]> {
  const buf = await file.arrayBuffer();
  const entries = await readZipTextEntries(buf);
  const slideKeys = Object.keys(entries)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/(\d+)/)?.[1] || 0);
      const nb = Number(b.match(/(\d+)/)?.[1] || 0);
      return na - nb;
    });
  if (!slideKeys.length) {
    throw new Error("No slides found inside .pptx archive");
  }
  const parser = new DOMParser();
  return slideKeys.map((key, idx) => {
    const doc = parser.parseFromString(entries[key], "application/xml");
    const paras = Array.from(doc.getElementsByTagName("a:p"))
      .map((p) =>
        Array.from(p.getElementsByTagName("a:t"))
          .map((t) => t.textContent || "")
          .join("")
          .trim()
      )
      .filter(Boolean);
    return {
      title: paras[0] || `Slide ${idx + 1}`,
      body: paras.slice(1).join("\n"),
      notes: "",
    };
  });
}
