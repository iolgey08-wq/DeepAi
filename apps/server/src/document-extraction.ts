import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { ChatMessage } from "./request-validation.js";

const MAX_PDF_PAGES = 100;
const MAX_EXTRACTED_CHARS = 120_000;

function decodeText(dataUrl: string) {
  const encoded = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const bytes = Buffer.from(encoded, "base64");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    throw new Error("TXT-файл должен быть сохранён в кодировке UTF-8.");
  }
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
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const pageText = content.items.map((item) => "str" in item ? item.str : "").join(" ").replace(/\s+/g, " ").trim();
      if (pageText) pages.push(pageText);
      total += pageText.length;
      if (total > MAX_EXTRACTED_CHARS) throw new Error("В PDF слишком много текста для одного запроса.");
    }
    const result = pages.join("\n\n");
    if (!result.trim()) throw new Error("В PDF не найден текст. Возможно, это скан без текстового слоя.");
    return result;
  } catch (error) {
    if (error instanceof Error && /^(PDF содержит слишком много страниц|В PDF слишком много текста|В PDF не найден текст)/.test(error.message)) {
      throw error;
    }
    throw new Error("Не удалось прочитать PDF. Проверьте, что файл не повреждён и не защищён паролем.");
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

export async function extractDocumentAttachments(messages: ChatMessage[]): Promise<ChatMessage[]> {
  const output: ChatMessage[] = [];
  for (const message of messages) {
    if (!message.files?.length) {
      output.push(message);
      continue;
    }
    // Each message allows at most two attachments. Extract those files in
    // parallel so a pair of PDFs does not pay two full parsing times in series.
    // Keep message order stable and avoid unbounded cross-message concurrency.
    const documents = await Promise.all(message.files.map(async (file) => {
      const extension = file.filename.split(".").pop()?.toLowerCase();
      const extracted = extension === "txt"
        ? decodeText(file.data)
        : extension === "pdf"
          ? await extractPdf(file.data)
          : "";
      if (!extracted.trim()) throw new Error(`В файле «${file.filename}» нет доступного текста.`);
      return `[Содержимое документа: ${file.filename}]\n${extracted.slice(0, MAX_EXTRACTED_CHARS)}`;
    }));
    output.push({
      ...message,
      content: [message.content, ...documents].filter(Boolean).join("\n\n"),
      files: undefined
    });
  }
  return output;
}
