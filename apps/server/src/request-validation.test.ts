import test from "node:test";
import assert from "node:assert/strict";
import { chatSchema, imageGenerationSchema, messageSchema } from "./request-validation.js";

const image = "data:image/png;base64,AAAA";
const pdf = "data:application/pdf;base64,AAAA";
const audio = "data:audio/mpeg;base64,AAAA";
const pcm = "data:audio/pcm;base64,AAAA";
const video = { filename: "clip.mp4", data: "data:video/mp4;base64,AAAA" };

test("accepts text-only and supported multimodal user messages", () => {
  assert.equal(messageSchema.safeParse({ role: "user", content: "Hello" }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "", images: [image] }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "report.pdf", data: pdf }] }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "документ.pdf", data: pdf }] }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "notes.txt", data: "data:text/plain;base64,AAAA" }] }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "Review", files: [{ filename: "../report.pdf", data: pdf }] }).success, false);
  const encodedAudio = messageSchema.safeParse({ role: "user", content: "", audio: { data: audio } });
  assert.equal(encodedAudio.success, true, JSON.stringify(encodedAudio));
  assert.equal(messageSchema.safeParse({ role: "user", content: "", audio: { data: pcm, sampleRate: 16000 } }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "", video }).success, true);
  assert.equal(messageSchema.safeParse({ role: "user", content: "", video: { filename: "видео.mp4", data: video.data } }).success, true);
});

test("rejects malformed or unsupported attachment MIME types", () => {
  assert.equal(messageSchema.safeParse({ role: "user", content: "", images: ["data:image/svg+xml;base64,AAAA"] }).success, false);
  assert.equal(messageSchema.safeParse({ role: "user", content: "", files: [{ filename: "payload.exe", data: pdf }] }).success, false);
  assert.equal(messageSchema.safeParse({ role: "user", content: "", files: [{ filename: "report.txt", data: pdf }] }).success, false);
  assert.equal(messageSchema.safeParse({ role: "user", content: "", files: [{ filename: "notes.md", data: "data:text/markdown;base64,AAAA" }] }).success, false);
  assert.equal(messageSchema.safeParse({ role: "user", content: "", audio: { data: "data:audio/unknown;base64,AAAA" } }).success, false);
  assert.equal(messageSchema.safeParse({ role: "user", content: "", video: { filename: "clip.mov", data: video.data } }).success, false);
});

test("requires PCM sample rate and rejects sample rate on encoded audio", () => {
  assert.equal(messageSchema.safeParse({ role: "user", content: "", audio: { data: pcm } }).success, false);
  assert.equal(messageSchema.safeParse({ role: "user", content: "", audio: { data: audio, sampleRate: 16000 } }).success, false);
  assert.equal(messageSchema.safeParse({ role: "user", content: "", audio: { data: pcm, sampleRate: 16000 } }).success, true);
});

test("attachments are restricted to user messages and empty messages are rejected", () => {
  assert.equal(messageSchema.safeParse({ role: "assistant", content: "", images: [image] }).success, false);
  assert.equal(messageSchema.safeParse({ role: "user", content: "  " }).success, false);
});

test("chat payload accepts at most one video and at most sixty messages", () => {
  assert.equal(chatSchema.safeParse({ messages: [{ role: "user", content: "Analyze", video }] }).success, true);
  assert.equal(chatSchema.safeParse({ messages: [{ role: "user", content: "A", video }, { role: "user", content: "B", video }] }).success, false);
  assert.equal(chatSchema.safeParse({ messages: [] }).success, false);
  assert.equal(chatSchema.safeParse({ messages: [{ role: "assistant", content: "Unexpected continuation" }] }).success, false);
  assert.equal(chatSchema.safeParse({ messages: Array.from({ length: 61 }, () => ({ role: "user", content: "x" })) }).success, false);
});


test("rejects malformed, non-canonical, and oversized Base64 attachment data", () => {
  const malformed = [
    "data:image/png;base64,AAA",
    "data:image/png;base64,AA=A",
    "data:image/png;base64,AAAA====",
    "data:image/png;base64,AA$A"
  ];
  for (const data of malformed) {
    assert.equal(messageSchema.safeParse({ role: "user", content: "", images: [data] }).success, false, data);
  }
  const oversizedImage = "data:image/png;base64," + Buffer.alloc(4 * 1024 * 1024 + 1).toString("base64");
  assert.equal(messageSchema.safeParse({ role: "user", content: "", images: [oversizedImage] }).success, false);
});

test("accepts an optional bounded model identifier in chat requests", () => {
  const messages = [{ role: "user", content: "Hello" }] as const;
  assert.equal(chatSchema.safeParse({ messages }).success, true);
  assert.equal(chatSchema.safeParse({ model: "provider/model-a", messages }).success, true);
  assert.equal(chatSchema.safeParse({ model: "", messages }).success, false);
  assert.equal(chatSchema.safeParse({ model: "x".repeat(161), messages }).success, false);
});


test("accepts opt-in web search and code interpreter flags", () => {
  const messages = [{ role: "user", content: "Research and calculate" }] as const;
  assert.equal(chatSchema.safeParse({ messages, webSearch: true }).success, true);
  assert.equal(chatSchema.safeParse({ messages, codeInterpreter: true }).success, true);
  assert.equal(chatSchema.safeParse({ messages, webSearch: true, codeInterpreter: true }).success, true);
  assert.equal(chatSchema.safeParse({ messages, webSearch: "yes" }).success, false);
  assert.equal(chatSchema.safeParse({ messages, codeInterpreter: 1 }).success, false);
});


test("validates bounded image generation prompts", () => {
  assert.equal(imageGenerationSchema.safeParse({ prompt: "A quiet mountain lake at sunrise" }).success, true);
  assert.equal(imageGenerationSchema.safeParse({ prompt: "   " }).success, false);
  assert.equal(imageGenerationSchema.safeParse({ prompt: "x".repeat(4001) }).success, false);
  assert.equal(imageGenerationSchema.safeParse({ prompt: 123 }).success, false);
});

test("enforces the combined decoded attachment limit across the entire conversation", () => {
  const maxImage = "data:image/png;base64," + Buffer.alloc(4 * 1024 * 1024).toString("base64");
  const extraImage = "data:image/png;base64," + Buffer.alloc(1 * 1024 * 1024).toString("base64");
  const atLimit = [
    { role: "user" as const, content: "first", images: [maxImage, maxImage, maxImage, maxImage] },
    { role: "user" as const, content: "second", images: [maxImage, maxImage, maxImage, maxImage] }
  ];
  const overLimit = [
    ...atLimit,
    { role: "user" as const, content: "third", images: [extraImage] }
  ];
  assert.equal(chatSchema.safeParse({ messages: atLimit }).success, false,
    "The latest message must be from the user; use conversation validation for the attachment-only boundary");
  assert.equal(chatSchema.safeParse({ messages: [
    { role: "user", content: "first", images: [maxImage, maxImage, maxImage, maxImage] },
    { role: "assistant", content: "acknowledged" },
    { role: "user", content: "second", images: [maxImage, maxImage, maxImage, maxImage] }
  ] }).success, true);
  assert.equal(chatSchema.safeParse({ messages: [
    { role: "user", content: "first", images: [maxImage, maxImage, maxImage, maxImage] },
    { role: "assistant", content: "acknowledged" },
    { role: "user", content: "second", images: [maxImage, maxImage, maxImage, maxImage] },
    { role: "assistant", content: "acknowledged" },
    { role: "user", content: "third", images: [extraImage] }
  ] }).success, false);
});

