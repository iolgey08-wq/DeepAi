import test from "node:test";
import assert from "node:assert/strict";
import { chatSchema, imageGenerationSchema, messageSchema } from "./request-validation.js";

const pdf = "data:application/pdf;base64,AAAA";
const txt = "data:text/plain;base64,AAAA";
const json = "data:application/json;base64,e30=";
const csv = "data:text/csv;base64,YQ==";
const md = "data:text/markdown;base64,SGVsbG8=";
const js = "data:text/javascript;base64,YQ==";

test("accepts text-only and common document, spreadsheet, data and code attachments", () => {
  assert.equal(messageSchema.safeParse({ role: "user", content: "Hello" }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "report.pdf", data: pdf }] }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "документ.pdf", data: pdf }] }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "notes.txt", data: txt }] }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "notes.json", data: json }] }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "table.csv", data: csv }] }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "readme.md", data: md }] }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "script.js", data: js }] }).success, true);
  const office = [
    ["report.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["book.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["slides.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ["text.odt", "application/vnd.oasis.opendocument.text"],
    ["sheet.ods", "application/vnd.oasis.opendocument.spreadsheet"],
    ["deck.odp", "application/vnd.oasis.opendocument.presentation"]
  ];
  for (const [filename, mime] of office) {
    assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename, data: `data:${mime};base64,AAAA` }] }).success, true, filename);
  }
  const modernOffice = [
    ["report.docm", "application/vnd.ms-word.document.macroEnabled.12"],
    ["template.dotx", "application/vnd.openxmlformats-officedocument.wordprocessingml.template"],
    ["template.dotm", "application/vnd.ms-word.template.macroEnabled.12"],
    ["book.xlsm", "application/vnd.ms-excel.sheet.macroEnabled.12"],
    ["template.xltx", "application/vnd.openxmlformats-officedocument.spreadsheetml.template"],
    ["template.xltm", "application/vnd.ms-excel.template.macroEnabled.12"],
    ["slides.pptm", "application/vnd.ms-powerpoint.presentation.macroEnabled.12"],
    ["template.potx", "application/vnd.openxmlformats-officedocument.presentationml.template"],
    ["template.potm", "application/vnd.ms-powerpoint.template.macroEnabled.12"],
    ["show.ppsx", "application/vnd.openxmlformats-officedocument.presentationml.slideshow"],
    ["show.ppsm", "application/vnd.ms-powerpoint.slideshow.macroEnabled.12"]
  ];
  for (const [filename, mime] of modernOffice) {
    assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename, data: `data:${mime};base64,AAAA` }] }).success, true, filename);
  }
});

test("rejects images, audio, and video because they are not supported by this Qwen-only build", () => {
  assert.equal(messageSchema.safeParse({ role: "user", content: "", images: ["data:image/png;base64,AAAA"] }).success, false);
  assert.equal(messageSchema.safeParse({ role: "user", content: "", audio: { data: "data:audio/mpeg;base64,AAAA" } }).success, false);
  assert.equal(messageSchema.safeParse({ role: "user", content: "", video: { filename: "clip.mp4", data: "data:video/mp4;base64,AAAA" } }).success, false);
});

test("rejects invalid file names, MIME mismatches, and unsupported file types", () => {
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "../report.pdf", data: pdf }] }).success, false);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "payload.exe", data: pdf }] }).success, false);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "report.txt", data: pdf }] }).success, false);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "notes.md", data: "data:text/markdown;base64,AAAA" }] }).success, true);
});

test("attachments are restricted to user messages and empty messages are rejected", () => {
  assert.equal(messageSchema.safeParse({ role: "assistant", content: "", files: [{ filename: "report.pdf", data: pdf }] }).success, false);
  assert.equal(messageSchema.safeParse({ role: "user", content: "  " }).success, false);
});

test("chat payload enforces message count and latest-user-message constraints", () => {
  assert.equal(chatSchema.safeParse({ messages: [{ role: "user", content: "Analyze" }] }).success, true);
  assert.equal(chatSchema.safeParse({ messages: [] }).success, false);
  assert.equal(chatSchema.safeParse({ messages: [{ role: "assistant", content: "Unexpected continuation" }] }).success, false);
  assert.equal(chatSchema.safeParse({ messages: Array.from({ length: 61 }, () => ({ role: "user", content: "x" })) }).success, false);
});

test("rejects malformed, non-canonical, and oversized Base64 document data", () => {
  for (const data of ["data:application/pdf;base64,AAA", "data:application/pdf;base64,AA=A", "data:application/pdf;base64,AAAA====", "data:application/pdf;base64,AA$A"]) {
    assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "report.pdf", data }] }).success, false, data);
  }
  const oversized = "data:application/pdf;base64," + Buffer.alloc(4 * 1024 * 1024 + 1).toString("base64");
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "report.pdf", data: oversized }] }).success, false);
});

test("accepts an optional bounded model identifier and boolean capability flags", () => {
  const messages = [{ role: "user", content: "Hello" }] as const;
  assert.equal(chatSchema.safeParse({ messages }).success, true);
  assert.equal(chatSchema.safeParse({ model: "provider/model-a", messages }).success, true);
  assert.equal(chatSchema.safeParse({ model: "", messages }).success, false);
  assert.equal(chatSchema.safeParse({ model: "x".repeat(161), messages }).success, false);
  assert.equal(chatSchema.safeParse({ messages, webSearch: true, codeInterpreter: false }).success, true);
  assert.equal(chatSchema.safeParse({ messages, webSearch: "yes" }).success, false);
});

test("validates bounded image generation prompts", () => {
  assert.equal(imageGenerationSchema.safeParse({ prompt: "A quiet mountain lake at sunrise" }).success, true);
  assert.equal(imageGenerationSchema.safeParse({ prompt: "   " }).success, false);
  assert.equal(imageGenerationSchema.safeParse({ prompt: "x".repeat(2049) }).success, false);
  assert.equal(imageGenerationSchema.safeParse({ prompt: 123 }).success, false);
});

test("enforces the combined decoded attachment limit", () => {
  const maxFile = "data:application/pdf;base64," + Buffer.alloc(4 * 1024 * 1024).toString("base64");
  const extraFile = "data:text/plain;base64," + Buffer.alloc(1).toString("base64");
  const atLimit = Array.from({ length: 4 }, (_, index) => ({ role: "user" as const, content: `message ${index}`, files: [{ filename: "one.pdf", data: maxFile }, { filename: "two.pdf", data: maxFile }] }));
  assert.equal(chatSchema.safeParse({ messages: atLimit }).success, true, "Exactly 32 MiB of decoded files should be accepted");
  const overLimit = [...atLimit, { role: "user" as const, content: "extra", files: [{ filename: "notes.txt", data: extraFile }] }];
  assert.equal(chatSchema.safeParse({ messages: overLimit }).success, false, "More than 32 MiB of decoded files should be rejected");
});


test("accepts BMP GIF and TIFF image files for OCR processing", () => {
  const cases = [
    ["scan.bmp", "image/bmp"],
    ["scan.gif", "image/gif"],
    ["scan.tif", "image/tiff"],
    ["scan.tiff", "image/tiff"]
  ];
  for (const [filename, mime] of cases) {
    const data = `data:${mime};base64,AAAA`;
    assert.equal(messageSchema.safeParse({ role: "user", content: "Прочитай изображение", files: [{ filename, data }] }).success, true, filename);
  }
});

