import { inflateRawSync } from "node:zlib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas } from "@napi-rs/canvas";
import { parseDoc, parsePpt, parseXls } from "@christophervr/ole2";
import { createWorker } from "tesseract.js";
import type { ChatMessage } from "./request-validation.js";

const MAX_PDF_PAGES = 100;
const MAX_EXTRACTED_CHARS = 120_000;
const MAX_ARCHIVE_ENTRIES = 40;
const MAX_ARCHIVE_ENTRY_BYTES = 2 * 1024 * 1024;
const MAX_SCANNED_PDF_PAGES = 10;
let ocrWorkerPromise: ReturnType<typeof createWorker> | undefined;

function decodeText(dataUrl: string) {
  const encoded = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const bytes = Buffer.from(encoded, "base64");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    throw new Error("Текстовый файл должен быть сохранён в кодировке UTF-8.");
  }
}

function decodeXml(value: string) {
  return value
    .replace(/&#x([\da-f]+);/giu, (_match, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&#(\d+);/gu, (_match, code: string) => String.fromCodePoint(Number.parseInt(code, 10)))
    .replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'").replace(/&amp;/gu, "&");
}

function resolveArchivePath(baseFile: string, target: string) {
  const combined = target.startsWith("/") ? target.slice(1) : `${baseFile.slice(0, baseFile.lastIndexOf("/") + 1)}${target}`;
  const parts: string[] = [];
  for (const part of combined.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

function columnName(index: number) {
  let value = index + 1;
  let result = "";
  while (value > 0) { value -= 1; result = String.fromCharCode(65 + value % 26) + result; value = Math.floor(value / 26); }
  return result;
}

function xmlText(xml: string) {
  return decodeXml(xml
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(/<w:tab\b[^>]*\/?\s*>/giu, "\t")
    .replace(/<w:br\b[^>]*\/?\s*>/giu, "\n")
    .replace(/<\/(?:w:p|a:p|text:p)\s*>/giu, "\n")
    .replace(/<\/w:tc\s*>/giu, "\t")
    .replace(/<\/w:tr\s*>/giu, "\n")
    .replace(/<\/table:table-cell\s*>/giu, "\t")
    .replace(/<\/table:table-row\s*>/giu, "\n")
    .replace(/<\/a:tr\s*>/giu, "\n")
    .replace(/<\/a:tc\s*>/giu, "\t")
    .replace(/<[^>]+>/gu, " ")
    .replace(/ +/gu, " ")
    .replace(/ *\n */gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim());
}

function extractRtf(value: string) {
  return value
    .replace(/\\'[\da-f]{2}/giu, (match) => String.fromCharCode(Number.parseInt(match.slice(2), 16)))
    .replace(/\\u(-?\d+)\??/gu, (_match, code: string) => String.fromCharCode(Number(code) < 0 ? Number(code) + 65536 : Number(code)))
    .replace(/\\(par|line)\b ?/giu, "\n")
    .replace(/\\tab\b ?/giu, "\t")
    .replace(/\\[a-z]+-?\d* ?/giu, "")
    .replace(/[{}]/gu, "")
    .replace(/\\([\\{}])/gu, "$1")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function extractHtml(value: string) {
  return decodeXml(value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, " ")
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr)\b[^>]*>/giu, "\n")
    .replace(/<[^>]+>/gu, " "))
    .replace(/[ \t]+/gu, " ")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

async function extractPdf(dataUrl: string) {
  const encoded = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const bytes = new Uint8Array(Buffer.from(encoded, "base64"));
  const task = getDocument({ data: bytes, useSystemFonts: true });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > MAX_PDF_PAGES) throw new Error(`PDF содержит слишком много страниц (максимум ${MAX_PDF_PAGES}).`);
    const pages: string[] = [];
    let total = 0;
    let scannedPages = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const positioned = content.items.flatMap((item) => "str" in item && "transform" in item
        ? [{ text: item.str, x: item.transform[4], y: item.transform[5], width: "width" in item ? item.width : 0 }]
        : []).filter((item) => item.text.trim()).sort((a, b) => Math.abs(b.y - a.y) > 2 ? b.y - a.y : a.x - b.x);
      const lines: Array<{ y: number; text: string; right: number }> = [];
      for (const item of positioned) {
        const existing = lines.find((candidate) => Math.abs(candidate.y - item.y) <= 2);
        if (!existing) lines.push({ y: item.y, text: item.text.trim(), right: item.x + item.width });
        else {
          const gap = item.x - existing.right;
          existing.text += (gap > 18 ? "\t" : " ") + item.text.trim();
          existing.right = Math.max(existing.right, item.x + item.width);
        }
      }
      let pageText = lines.sort((a, b) => b.y - a.y).map((entry) => entry.text).join("\n").replace(/[ \t]+/gu, " ").trim();
      if (!pageText) {
        scannedPages += 1;
        if (scannedPages > MAX_SCANNED_PDF_PAGES) throw new Error("В PDF слишком много страниц-сканов для OCR (максимум 10).");
        const viewport = page.getViewport({ scale: 1.4 });
        const scale = Math.min(1, 1800 / viewport.width);
        const scaledViewport = page.getViewport({ scale: 1.4 * scale });
        const canvas = createCanvas(Math.ceil(scaledViewport.width), Math.ceil(scaledViewport.height));
        const context = canvas.getContext("2d");
        await page.render({
          canvas: canvas as unknown as HTMLCanvasElement,
          canvasContext: context as unknown as CanvasRenderingContext2D,
          viewport: scaledViewport
        }).promise;
        const worker = await (ocrWorkerPromise ??= createWorker("eng+rus"));
        const recognized = await worker.recognize(await canvas.encode("png"));
        pageText = recognized.data.text.trim();
        if (pageText) pageText = "[OCR] " + pageText;
      }
      if (pageText) pages.push(pageText);
      total += pageText.length;
      if (total > MAX_EXTRACTED_CHARS) throw new Error("В PDF слишком много текста для одного запроса.");
    }
    const result = pages.join("\n\n");
    if (!result.trim()) throw new Error("В PDF не найден текст. Возможно, это скан без текстового слоя.");
    return result;
  } catch (error) {
    if (error instanceof Error && /^(PDF содержит слишком много страниц|В PDF слишком много страниц-сканов|В PDF слишком много текста|В PDF не найден текст)/.test(error.message)) throw error;
    throw new Error("Не удалось прочитать PDF. Проверьте, что файл не повреждён и не защищён паролем.");
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

function unzipTextEntries(dataUrl: string) {
  const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  const minEnd = Math.max(0, bytes.length - 65_557);
  const endSignature = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const end = bytes.lastIndexOf(endSignature);
  if (end < minEnd || end + 22 > bytes.length) throw new Error("Архив ZIP повреждён или имеет неподдерживаемый формат.");
  const entryCount = bytes.readUInt16LE(end + 10);
  const centralOffset = bytes.readUInt32LE(end + 16);
  if (entryCount > MAX_ARCHIVE_ENTRIES) throw new Error(`В архиве слишком много файлов (максимум ${MAX_ARCHIVE_ENTRIES}).`);
  const entries = new Map<string, string>();
  let cursor = centralOffset;
  let total = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== 0x02014b50) throw new Error("Центральный каталог ZIP повреждён.");
    const flags = bytes.readUInt16LE(cursor + 8);
    if (flags & 1) throw new Error("Зашифрованные ZIP-архивы пока не поддерживаются.");
    const method = bytes.readUInt16LE(cursor + 10);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const uncompressedSize = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    cursor += 46 + nameLength + extraLength + commentLength;
    if (!name || name.endsWith("/") || name.startsWith("/") || name.includes("\\") || name.split("/").includes("..") || /^[a-z]:/iu.test(name)) continue;
    if (uncompressedSize > MAX_ARCHIVE_ENTRY_BYTES) throw new Error("Один из файлов архива превышает лимит распаковки.");
    total += uncompressedSize;
    if (total > MAX_EXTRACTED_CHARS * 4) throw new Error("Распакованный архив превышает безопасный лимит.");
    if (localOffset + 30 > bytes.length || bytes.readUInt32LE(localOffset) !== 0x04034b50) throw new Error("Локальная запись ZIP повреждена.");
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart < localOffset || dataStart + compressedSize > bytes.length) throw new Error("Данные ZIP-файла повреждены.");
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
    let output: Buffer;
    if (method === 0) output = Buffer.from(compressed);
    else if (method === 8) output = inflateRawSync(compressed, { maxOutputLength: MAX_ARCHIVE_ENTRY_BYTES });
    else continue;
    if (output.length !== uncompressedSize) throw new Error("Размер распакованного файла не совпадает с ZIP-записью.");
    if (/\.(?:xml|rels|txt|csv|tsv|md|json|ya?ml|html?|css|js|ts|tsx?|jsx|py|java|c|h|cpp|hpp|go|rs|sql|sh|toml|ini|log|env|properties|bat|ps1|php|rb|swift|kt|cs|r|tex|vue|svelte|ipynb)$/iu.test(name)) {
      entries.set(name, output.toString("utf8"));
    }
  }
  return entries;
}

function extractOfficeArchive(extension: string, dataUrl: string) {
  const entries = unzipTextEntries(dataUrl);
  const get = (name: string) => entries.get(name) ?? "";
  let result = "";
  if (extension === "docx") {
    const parts = [
      ["Основной текст", "word/document.xml"],
      ...[...entries.keys()].filter((name) => /^word\/(?:header|footer)\d+\.xml$/u.test(name)).sort().map((name) => [name.includes("header") ? "Колонтитул" : "Нижний колонтитул", name] as const),
      ...["word/footnotes.xml", "word/endnotes.xml", "word/comments.xml"].filter((name) => entries.has(name)).map((name) => [name.includes("footnotes") ? "Сноски" : name.includes("endnotes") ? "Концевые сноски" : "Комментарии", name] as const)
    ];
    result = parts.map(([label, name]) => {
      const text = xmlText(get(name));
      return text ? label + ":\n" + text : "";
    }).filter(Boolean).join("\n\n");
  }
  else if (extension === "odt") result = xmlText(get("content.xml"));
  else if (extension === "pptx") {
    result = [...entries.entries()]
      .filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/u.test(name))
      .sort(([a], [b]) => Number(a.match(/slide(\d+)/u)?.[1]) - Number(b.match(/slide(\d+)/u)?.[1]))
      .map(([, xml], index) => `Слайд ${index + 1}\n${xmlText(xml)}`).join("\n\n");
    const notes = [...entries.entries()]
      .filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/u.test(name))
      .sort(([a], [b]) => Number(a.match(/slide(\d+)/u)?.[1]) - Number(b.match(/slide(\d+)/u)?.[1]))
      .flatMap(([slideName]) => {
        const slideNumber = Number(slideName.match(/slide(\d+)/u)?.[1]);
        const relsName = `ppt/slides/_rels/slide${slideNumber}.xml.rels`;
        const rels = get(relsName);
        const relation = [...rels.matchAll(/<Relationship\b([^>]*)\/?\s*>/giu)]
          .find((match) => /\/notesSlide$/u.test(/\bType="([^"]+)"/u.exec(match[1])?.[1] ?? ""));
        const target = relation ? /\bTarget="([^"]+)"/u.exec(relation[1])?.[1] : undefined;
        if (!target) return [];
        const resolved = target.startsWith("/")
          ? target.slice(1)
          : (`ppt/slides/${target}`).split("/").reduce<string[]>((parts, part) => {
              if (part === "..") parts.pop();
              else if (part !== "." && part) parts.push(part);
              return parts;
            }, []).join("/");
        const xml = get(resolved);
        const text = xmlText(xml);
        return text ? [`Заметки к слайду ${slideNumber}: ${text}`] : [];
      });
    if (notes.length) result += "\n\n" + notes.join("\n\n");
  } else if (extension === "odp") {
    result = xmlText(get("content.xml"));
  } else if (extension === "xlsx" || extension === "ods") {
    const shared = extension === "xlsx"
      ? [...get("xl/sharedStrings.xml").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/giu)].map((match) => xmlText(match[1]))
      : [];
    const sheetNames = new Map<string, string>();
    if (extension === "xlsx") {
      const rels = new Map([...get("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b([^>]*)\/?\s*>/giu)]
        .map((match) => {
          const id = /\bId="([^"]+)"/u.exec(match[1])?.[1] ?? "";
          const target = /\bTarget="([^"]+)"/u.exec(match[1])?.[1] ?? "";
          return [id, resolveArchivePath("xl/workbook.xml", target)] as const;
        }));
      for (const match of get("xl/workbook.xml").matchAll(/<sheet\b([^>]*)\/?\s*>/giu)) {
        const name = /\bname="([^"]*)"/u.exec(match[1])?.[1];
        const id = /\br:id="([^"]+)"/u.exec(match[1])?.[1];
        const target = id ? rels.get(id) : undefined;
        if (name && target) sheetNames.set(target, decodeXml(name));
      }
    }
    const sheets = [...entries.entries()]
      .filter(([name]) => extension === "xlsx" ? /^xl\/worksheets\/sheet\d+\.xml$/u.test(name) : /content\.xml$/u.test(name))
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
    result = sheets.map(([name, xml], index) => {
      if (extension === "ods") {
        const rows = [...xml.matchAll(/<table:table-row\b([^>]*)>([\s\S]*?)<\/table:table-row>/giu)].flatMap((row) => {
          const cells: string[] = [];
          for (const cell of row[2].matchAll(/<table:table-cell\b([^>]*)>([\s\S]*?)<\/table:table-cell>/giu)) {
            const attrs = cell[1];
            const body = cell[2] ?? "";
            const repeated = Math.min(100, Number(/\bnumber-columns-repeated="(\d+)"/u.exec(attrs)?.[1] ?? 1));
            const value = /\bstring-value="([^"]*)"/u.exec(attrs)?.[1]
              ?? /<text:p\b[^>]*>([\s\S]*?)<\/text:p>/iu.exec(body)?.[1]
              ?? /\bvalue="([^"]*)"/u.exec(attrs)?.[1]
              ?? "";
            const text = value ? xmlText(value) : "";
            for (let count = 0; count < repeated; count += 1) cells.push(text);
          }
          const line = cells.join(" | ");
          const repeatedRows = Math.min(100, Number(/\bnumber-rows-repeated="(\d+)"/u.exec(row[1])?.[1] ?? 1));
          return Array.from({ length: repeatedRows }, () => line);
        });
        return `Лист ${index + 1}\n${rows.join("\n")}`;
      }
      const rows = [...xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/giu)].map((row) =>
        [...row[2].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/giu)].map((cell) => {
          const type = /\bt="([^"]+)"/u.exec(cell[1])?.[1];
          const reference = /\br="([^"]+)"/u.exec(cell[1])?.[1] ?? "";
          const formula = /<f\b[^>]*>([\s\S]*?)<\/f>/iu.exec(cell[2])?.[1];
          const value = /<v\b[^>]*>([\s\S]*?)<\/v>/iu.exec(cell[2])?.[1];
          const inline = /<is\b[^>]*>([\s\S]*?)<\/is>/iu.exec(cell[2])?.[1];
          const raw = inline ? xmlText(inline) : value ? decodeXml(value) : "";
          const resolved = type === "s" ? shared[Number(raw)] ?? raw : type === "b" ? (raw === "1" ? "TRUE" : "FALSE") : raw;
          return `${reference ? reference + ": " : ""}${resolved}${formula ? ` [формула: ${decodeXml(formula)}]` : ""}`;
        }).join(" | ")
      );
      const label = sheetNames.get(name) ?? `Лист ${index + 1}`;
      return `${label}\n${rows.join("\n")}`;
    }).join("\n\n");
    if (extension === "xlsx") {
      const charts = [...entries.entries()]
        .filter(([name]) => /^xl\/charts\/chart\d+\.xml$/u.test(name))
        .sort(([a], [b]) => Number(a.match(/chart(\d+)/u)?.[1]) - Number(b.match(/chart(\d+)/u)?.[1]))
        .map(([name, xml], index) => {
          const title = [...xml.matchAll(/<(?:c|a):t>([\s\S]*?)<\/(?:c|a):t>/giu)].map((match) => decodeXml(match[1])).filter(Boolean).join(" ");
          const values = [...xml.matchAll(/<c:(?:v|f)>([\s\S]*?)<\/c:(?:v|f)>/giu)].map((match) => decodeXml(match[1])).filter(Boolean);
          return values.length ? `Диаграмма ${index + 1}${title ? " — " + title : ""}: ${values.join(" | ")}` : "";
        }).filter(Boolean);
      if (charts.length) result += "\n\n" + charts.join("\n");
    }
  }
  if (!result.trim()) throw new Error(`В файле ${extension.toUpperCase()} не найден доступный текст.`);
  return result;
}


async function extractImageText(dataUrl: string) {
  const comma = dataUrl.indexOf(",");
  const bytes = Buffer.from(dataUrl.slice(comma + 1), "base64");
  try {
    ocrWorkerPromise ??= createWorker("eng+rus");
    const worker = await ocrWorkerPromise;
    const result = await worker.recognize(bytes);
    const text = result.data.text.trim();
    if (!text) throw new Error("На изображении не удалось распознать текст.");
    return text;
  } catch (error) {
    if (error instanceof Error && error.message === "На изображении не удалось распознать текст.") throw error;
    ocrWorkerPromise = undefined;
    throw new Error("Не удалось распознать текст на изображении. Попробуйте более чёткое фото.");
  }
}

function extractLegacyOffice(extension: string, dataUrl: string) {
  const bytes = new Uint8Array(Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64"));
  if (extension === "doc") {
    const document = parseDoc(bytes);
    const paragraphs = document.stories.flatMap((story) => story.paragraphs.map((paragraph) => paragraph.text));
    const text = paragraphs.join("\n").trim();
    if (!text) throw new Error("В DOC не найден текст.");
    return text;
  }
  if (extension === "xls") {
    const workbook = parseXls(bytes);
    const sections = workbook.sheets.slice(0, 8).map((sheet) => {
      const rows: string[] = [];
      for (let row = 0; row < 160; row += 1) {
        const cells: string[] = [];
        for (let col = 0; col < 40; col += 1) {
          try {
            const cell = sheet.cell(row, col) as { value?: unknown; formula?: string };
            const value = cell.value;
            const display = value === null || value === undefined ? "" : String(value);
            const formula = cell.formula ? " [формула: " + cell.formula + "]" : "";
            cells.push(display || formula ? columnName(col) + (row + 1) + ": " + display + formula : "");
          } catch { cells.push(""); }
        }
        const line = cells.filter(Boolean).join(" | ");
        if (line) rows.push(line);
      }
      return (sheet.name || "Лист") + "\n" + rows.join("\n");
    });
    const text = sections.join("\n\n").trim();
    if (!text) throw new Error("В XLS не найдены заполненные ячейки.");
    return text;
  }
  const presentation = parsePpt(bytes);
  const slides = presentation.slides.slice(0, 100).map((slide, index) => {
    const texts = slide.texts.map((item) => item.text).filter(Boolean);
    return "Слайд " + (index + 1) + "\n" + texts.join("\n");
  });
  const text = slides.join("\n\n").trim();
  if (!text) throw new Error("В PPT не найден текст.");
  return text;
}

function extractZip(dataUrl: string) {
  const entries = unzipTextEntries(dataUrl);
  const files = [...entries.entries()]
    .filter(([name]) => !name.startsWith("__MACOSX/"))
    .slice(0, 20)
    .map(([name, value]) => `Файл: ${name}\n${value}`);
  if (!files.length) throw new Error("В ZIP не найдено поддерживаемых текстовых файлов.");
  return files.join("\n\n");
}

function extractTextFile(extension: string, dataUrl: string) {
  const value = decodeText(dataUrl);
  if (extension === "rtf") return extractRtf(value);
  if (extension === "html" || extension === "htm") return extractHtml(value);
  if (extension === "json" || extension === "ipynb") {
    try { return JSON.stringify(JSON.parse(value), null, 2); }
    catch { throw new Error("JSON-файл содержит синтаксическую ошибку."); }
  }
  return value;
}


function inspectApk(dataUrl: string) {
  const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  const minEnd = Math.max(0, bytes.length - 65_557);
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < minEnd || end + 22 > bytes.length) throw new Error("APK повреждён: ZIP-каталог не найден.");
  const count = bytes.readUInt16LE(end + 10);
  const centralOffset = bytes.readUInt32LE(end + 16);
  if (count > 20_000 || centralOffset >= bytes.length) throw new Error("APK имеет некорректную структуру.");
  const names: string[] = [];
  let cursor = centralOffset;
  for (let i = 0; i < count; i += 1) {
    if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== 0x02014b50) throw new Error("APK повреждён: неверный ZIP-каталог.");
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    if (cursor + 46 + nameLength + extraLength + commentLength > bytes.length) throw new Error("APK повреждён: неверная запись архива.");
    names.push(bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8"));
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  if (!names.includes("AndroidManifest.xml")) throw new Error("Файл не похож на APK: AndroidManifest.xml не найден.");
  const dex = names.filter((name) => /^classes(?:\d+)?\.dex$/u.test(name));
  const native = names.filter((name) => /^lib\/[^/]+\/[^/]+\.so$/u.test(name));
  const assets = names.filter((name) => name.startsWith("assets/"));
  return [
    "Тип: Android APK (установочный пакет)",
    "Размер: " + bytes.length.toLocaleString("ru-RU") + " байт",
    "Файлов внутри: " + names.length,
    "AndroidManifest.xml: присутствует (бинарный манифест не декодируется)",
    "DEX-файлы: " + (dex.length ? dex.join(", ") : "не найдены"),
    "Нативные библиотеки: " + native.length,
    "Ресурсы assets: " + assets.length,
    "Список содержимого (первые 80):\n" + names.slice(0, 80).join("\n")
  ].join("\n");
}

function inspectExe(dataUrl: string) {
  const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  if (bytes.length < 64 || bytes.toString("ascii", 0, 2) !== "MZ") throw new Error("Файл не является корректным Windows EXE (нет сигнатуры MZ).");
  const peOffset = bytes.readUInt32LE(0x3c);
  if (peOffset + 24 > bytes.length || bytes.toString("ascii", peOffset, peOffset + 4) !== "PE\0\0") throw new Error("Файл EXE повреждён: PE-заголовок не найден.");
  const machine = bytes.readUInt16LE(peOffset + 4);
  const sectionCount = bytes.readUInt16LE(peOffset + 6);
  const optionalSize = bytes.readUInt16LE(peOffset + 20);
  const optional = peOffset + 24;
  const magic = optionalSize >= 2 && optional + optionalSize <= bytes.length ? bytes.readUInt16LE(optional) : 0;
  const subsystem = optionalSize >= 70 && optional + 70 <= bytes.length ? bytes.readUInt16LE(optional + 68) : 0;
  const architectures: Record<number, string> = { 0x014c: "x86 (32-bit)", 0x8664: "x64 (64-bit)", 0xaa64: "ARM64", 0x01c4: "ARM" };
  const subsystems: Record<number, string> = { 2: "Windows GUI", 3: "Windows console", 9: "Windows CE GUI", 10: "EFI application" };
  const sections: string[] = [];
  let sectionOffset = optional + optionalSize;
  for (let i = 0; i < Math.min(sectionCount, 96) && sectionOffset + 40 <= bytes.length; i += 1, sectionOffset += 40) {
    sections.push(bytes.subarray(sectionOffset, sectionOffset + 8).toString("ascii").replace(/\0.*$/u, ""));
  }
  const ascii = bytes.toString("latin1").match(/[\x20-\x7e]{6,}/gu) ?? [];
  const unicode = bytes.toString("utf16le").match(/(?:[\x20-\x7e]\0){6,}/gu) ?? [];
  const strings = [...new Set([...ascii, ...unicode.map((value) => value.replace(/\0/g, ""))])].slice(0, 100);
  return [
    "Тип: Windows PE executable (EXE)",
    "Размер: " + bytes.length.toLocaleString("ru-RU") + " байт",
    "Архитектура: " + (architectures[machine] ?? "неизвестная (0x" + machine.toString(16) + ")"),
    "Формат заголовка: " + (magic === 0x10b ? "PE32" : magic === 0x20b ? "PE32+" : "неизвестен"),
    "Подсистема: " + (subsystems[subsystem] ?? (subsystem ? "код " + subsystem : "не указана")),
    "Секции: " + (sections.join(", ") || "не прочитаны"),
    "Извлечённые печатные строки (неполный список):\n" + (strings.join("\n") || "не найдены"),
    "Безопасность: файл не запускался; это только чтение заголовка и строк."
  ].join("\n");
}
\nexport async function extractDocumentAttachments(messages: ChatMessage[]): Promise<ChatMessage[]> {
  const output: ChatMessage[] = [];
  for (const message of messages) {
    if (!message.files?.length) {
      output.push(message);
      continue;
    }
    const documents = await Promise.all(message.files.map(async (file) => {
      const extension = file.filename.split(".").pop()?.toLowerCase() ?? "";
      const extracted = ["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff"].includes(extension)
        ? await extractImageText(file.data)
        : ["doc", "xls", "ppt"].includes(extension)
          ? extractLegacyOffice(extension, file.data)
          : extension === "pdf"
            ? await extractPdf(file.data)
            : ["docx", "docm", "dotx", "dotm"].includes(extension)
              ? extractOfficeArchive("docx", file.data)
              : ["xlsx", "xlsm", "xltx", "xltm"].includes(extension)
                ? extractOfficeArchive("xlsx", file.data)
                : ["pptx", "pptm", "potx", "potm", "ppsx", "ppsm"].includes(extension)
                  ? extractOfficeArchive("pptx", file.data)
                  : ["odt", "ods", "odp"].includes(extension)
                    ? extractOfficeArchive(extension, file.data)
              : extension === "apk"
                ? inspectApk(file.data)
                : extension === "exe"
                  ? inspectExe(file.data)
                  : extension === "zip"
                    ? extractZip(file.data)
                    : extractTextFile(extension, file.data);
      if (!extracted.trim()) throw new Error(`В файле «${file.filename}» нет доступного текста.`);
      return `[Содержимое файла: ${file.filename}]\n${extracted.slice(0, MAX_EXTRACTED_CHARS)}`;
    }));
    output.push({
      ...message,
      content: [message.content, ...documents].filter(Boolean).join("\n\n"),
      files: undefined
    });
  }
  return output;
}
