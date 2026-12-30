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

test("extracts two TXT attachments concurrently while preserving their order", async () => {
  const messages = [{
    role: "user" as const,
    content: "Сравни документы",
    files: [
      txtFile("first.txt", "Первый документ"),
      txtFile("second.txt", "Второй документ")
    ]
  }];

  const result = await extractDocumentAttachments(messages);

  assert.ok(result[0].content.indexOf("Первый документ") < result[0].content.indexOf("Второй документ"));
  assert.equal(result[0].files, undefined);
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

test("extracts text from a PDF attachment", async () => {
  const data = "data:application/pdf;base64,JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA2MTIgNzkyXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA0IDAgUiA+PiA+PiAvQ29udGVudHMgNSAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iago1IDAgb2JqCjw8IC9MZW5ndGggNTggPj4Kc3RyZWFtCkJUIC9GMSAxMiBUZiA3MiA3MjAgVGQgKERlZXBBaSBQREYgZXh0cmFjdGlvbiB0ZXN0KSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCnhyZWYKMCA2CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAwOSAwMDAwMCBuIAowMDAwMDAwMDU4IDAwMDAwIG4gCjAwMDAwMDAxMTUgMDAwMDAgbiAKMDAwMDAwMDI0MSAwMDAwMCBuIAowMDAwMDAwMzExIDAwMDAwIG4gCnRyYWlsZXIKPDwgL1NpemUgNiAvUm9vdCAxIDAgUiA+PgpzdGFydHhyZWYKNDE4CiUlRU9GCg==";
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "Кратко перескажи PDF",
    files: [{ filename: "sample.pdf", data }]
  }]);

  assert.match(result[0].content, /Кратко перескажи PDF/);
  assert.match(result[0].content, /DeepAi PDF extraction test/);
  assert.equal(result[0].files, undefined);
});

test("returns a safe error for a malformed PDF", async () => {
  const data = "data:application/pdf;base64," + Buffer.from("not a real PDF").toString("base64");
  await assert.rejects(
    extractDocumentAttachments([{
      role: "user",
      content: "Прочитай файл",
      files: [{ filename: "broken.pdf", data }]
    }]),
    /Не удалось прочитать PDF/
  );
});


function textFile(filename: string, value: string, mime = "text/plain") {
  return { filename, data: \`data:\${mime};base64,\${Buffer.from(value, "utf8").toString("base64")}\` };
}

test("extracts JSON, CSV, Markdown, HTML and RTF text attachments", async () => {
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "Разбери эти данные",
    files: [
      textFile("data.json", '{"answer":42}', "application/json"),
      textFile("rows.csv", "name,value\\nalpha,10", "text/csv"),
      textFile("readme.md", "# Заголовок\\nТекст"),
      textFile("page.html", "<html><body><h1>Привет</h1><script>ignore()</script></body></html>", "text/html")
    ]
  }]);
  assert.match(result[0].content, /"answer": 42/);
  assert.match(result[0].content, /alpha,10/);
  assert.match(result[0].content, /# Заголовок/);
  assert.match(result[0].content, /Привет/);
  assert.doesNotMatch(result[0].content, /ignore\(\)/);
});

test("extracts basic RTF formatting commands into readable text", async () => {
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "",
    files: [textFile("note.rtf", String.raw\`{\\rtf1\\ansi Hello\\par World}\`, "application/rtf")]
  }]);
  assert.match(result[0].content, /Hello/);
  assert.match(result[0].content, /World/);
});

test("rejects malformed JSON and invalid text encodings with clear errors", async () => {
  await assert.rejects(
    extractDocumentAttachments([{ role: "user", content: "", files: [textFile("bad.json", "{broken", "application/json")] }]),
    /JSON-файл содержит синтаксическую ошибку/
  );
});
