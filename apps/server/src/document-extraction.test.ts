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

test("extracts text from a PDF attachment", async () => {
  const data = "data:application/pdf;base64,JVBERi0xLjMKJZOMi54gUmVwb3J0TGFiIEdlbmVyYXRlZCBQREYgZG9jdW1lbnQgKG9wZW5zb3VyY2UpCjEgMCBvYmoKPDwKL0YxIDIgMCBSCj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9CYXNlRm9udCAvSGVsdmV0aWNhIC9FbmNvZGluZyAvV2luQW5zaUVuY29kaW5nIC9OYW1lIC9GMSAvU3VidHlwZSAvVHlwZTEgL1R5cGUgL0ZvbnQKPj4KZW5kb2JqCjMgMCBvYmoKPDwKL0NvbnRlbnRzIDcgMCBSIC9NZWRpYUJveCBbIDAgMCA1OTUuMjc1NiA4NDEuODg5OCBdIC9QYXJlbnQgNiAwIFIgL1Jlc291cmNlcyA8PAovRm9udCAxIDAgUiAvUHJvY1NldCBbIC9QREYgL1RleHQgL0ltYWdlQiAvSW1hZ2VDIC9JbWFnZUkgXQo+PiAvUm90YXRlIDAgL1RyYW5zIDw8Cgo+PiAKICAvVHlwZSAvUGFnZQo+PgplbmRvYmoKNCAwIG9iago8PAovUGFnZU1vZGUgL1VzZU5vbmUgL1BhZ2VzIDYgMCBSIC9UeXBlIC9DYXRhbG9nCj4+CmVuZG9iago1IDAgb2JqCjw8Ci9BdXRob3IgKGFub255bW91cykgL0NyZWF0aW9uRGF0ZSAoRDoyMDI2MTIyODA2NDMxMSswMCcwMCcpIC9DcmVhdG9yIChhbm9ueW1vdXMpIC9LZXl3b3JkcyAoKSAvTW9kRGF0ZSAoRDoyMDI2MTIyODA2NDMxMSswMCcwMCcpIC9Qcm9kdWNlciAoUmVwb3J0TGFiIFBERiBMaWJyYXJ5IC0gXChvcGVuc291cmNlXCkpIAogIC9TdWJqZWN0ICh1bnNwZWNpZmllZCkgL1RpdGxlICh1bnRpdGxlZCkgL1RyYXBwZWQgL0ZhbHNlCj4+CmVuZG9iago2IDAgb2JqCjw8Ci9Db3VudCAxIC9LaWRzIFsgMyAwIFIgXSAvVHlwZSAvUGFnZXMKPj4KZW5kb2JqCjcgMCBvYmoKPDwKL0ZpbHRlciBbIC9BU0NJSTg1RGVjb2RlIC9GbGF0ZURlY29kZSBdIC9MZW5ndGggMTIwCj4+CnN0cmVhbQpHYXBRaDBFPUYsMFVcSDNUXHBOWVReUUtrP3RjPklQLDtXI1UxXjIzaWhQRU1fP0NXNEtJU2k8IVs3YCNPQl9xdVFkakxkYSVWMGUoSDcmdE1OWF5QkhAYWI0R0FzSmlZInQ+Tz1aKHMvV2EhOi9jXVJ0KGV0fj5lbmRzdHJlYW0KZW5kb2JqCnhyZWYKMCA4CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDA2MSAwMDAwMCBuIAowMDAwMDAwMDkyIDAwMDAwIG4gCjAwMDAwMDAxOTkgMDAwMDAgbiAKMDAwMDAwMDQwMiAwMDAwMCBuIAowMDAwMDAwNDcwIDAwMDAwIG4gCjAwMDAwMDA3MzEgMDAwMDAgbiAKMDAwMDAwMDc5MCAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9JRCAKWzwwMzEzYzU3ZDAzNDJkZDA3OTZjZTQ1MTkzODRjNDNiYj48MDMxM2M1N2QwMzQyZGQwNzk2Y2U0NTE5Mzg0YzQzYmI+XQolIFJlcG9ydExhYiBnZW5lcmF0ZWQgUERGIGRvY3VtZW50IC0tIGRpZ2VzdCAob3BlbnNvdXJjZSkKCi9JbmZvIDUgMCBSCi9Sb290IDQgMCBSCi9TaXplIDgKPj4Kc3RhcnR4cmVmCjEwMDAKJSVFT0YK";
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "Кратко перескажи PDF",
    files: [{ filename: "sample.pdf", data }]
  }]);

  assert.match(result[0].content, /Кратко перескажи PDF/);
  assert.match(result[0].content, /DeepAi PDF extraction test/);
  assert.equal(result[0].files, undefined);
});
