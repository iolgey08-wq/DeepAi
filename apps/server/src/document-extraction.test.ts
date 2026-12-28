import test from "node:test";
import assert from "node:assert/strict";
import { extractDocumentAttachments } from "./document-extraction.js";

function txtFile(filename: string, value: string) {
  return {
    filename,
    data: "data:text/plain;base64," + Buffer.from(value, "utf8").toString("base64")
  };
}

test("extracts UTF-8 TXT attachments into the user message", async () => {
  const messages = [{
    role: "user" as const,
    content: "Проанализируй документ",
    files: [txtFile("notes.txt", "Первая строка\nВторая строка")]
  }];

  const result = await extractDocumentAttachments(messages);

  assert.equal(result.length, 1);
  assert.match(result[0].content, /Проанализируй документ/);
  assert.match(result[0].content, /Первая строка\nВторая строка/);
  assert.match(result[0].content, /Содержимое документа: notes.txt/);
  assert.equal(result[0].files, undefined);
  assert.equal(messages[0].files?.length, 1, "does not mutate the input");
});

test("removes a UTF-8 BOM while extracting TXT", async () => {
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "",
    files: [txtFile("bom.txt", "\uFEFFТекст")]
  }]);

  assert.match(result[0].content, /Текст/);
  assert.doesNotMatch(result[0].content, /\uFEFF/);
});

test("rejects TXT files that are not valid UTF-8", async () => {
  const data = "data:text/plain;base64," + Buffer.from([0xff, 0xfe, 0xfd]).toString("base64");
  await assert.rejects(
    extractDocumentAttachments([{ role: "user", content: "", files: [{ filename: "broken.txt", data }] }]),
    /UTF-8/
  );
});

test("leaves messages without attachments unchanged", async () => {
  const messages = [{ role: "user" as const, content: "Привет" }];
  const result = await extractDocumentAttachments(messages);

  assert.deepEqual(result, messages);
});
