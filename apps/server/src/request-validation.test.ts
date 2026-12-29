import test from "node:test";
import assert from "node:assert/strict";
import { chatSchema, imageGenerationSchema, messageSchema } from "./request-validation.js";

const pdf = "data:application/pdf;base64,AAAA";
const txt = "data:text/plain;base64,AAAA";

test("accepts text-only and supported PDF/TXT user messages", () => {
  assert.equal(messageSchema.safeParse({ role: "user", content: "Hello" }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "report.pdf", data: pdf }] }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "документ.pdf", data: pdf }] }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "notes.txt", data: txt }] }).success, true);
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
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "notes.md", data: "data:text/markdown;base64,AAAA" }] }).success, false);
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

test("rejects malformed, non-canonical, and oversized Base64 PDF/TXT data", () => {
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

test("enforces the combined decoded PDF/TXT attachment limit", () => {
  const maxFile = "data:application/pdf;base64," + Buffer.alloc(4 * 1024 * 1024).toString("base64");
  const extraFile = "data:text/plain;base64," + Buffer.alloc(1).toString("base64");
  const atLimit = Array.from({ length: 4 }, (_, index) => ({ role: "user" as const, content: `message ${index}`, files: [{ filename: "one.pdf", data: maxFile }, { filename: "two.pdf", data: maxFile }] }));
  assert.equal(chatSchema.safeParse({ messages: atLimit }).success, true, "Exactly 32 MiB of decoded files should be accepted");
  const overLimit = [...atLimit, { role: "user" as const, content: "extra", files: [{ filename: "notes.txt", data: extraFile }] }];
  assert.equal(chatSchema.safeParse({ messages: overLimit }).success, false, "More than 32 MiB of decoded files should be rejected");
});
