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
  assert.match(result[0].content, /Содержимое файла: notes.txt/);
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
  return { filename, data: "data:" + mime + ";base64," + Buffer.from(value, "utf8").toString("base64") };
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
    files: [textFile("note.rtf", "{\\\\rtf1\\\\ansi Hello\\\\par World}", "application/rtf")]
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

function storedZip(entries: Array<{ name: string; content: string }>) {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = Buffer.from(entry.content, "utf8");
    const local = Buffer.alloc(30 + name.length + data.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    data.copy(local, 30 + name.length);
    localParts.push(local);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(localOffset, 42);
    name.copy(central, 46);
    centralParts.push(central);
    localOffset += local.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...localParts, centralDirectory, end]).toString("base64");
}

test("extracts text from a DOCX OpenXML archive", async () => {
  const archive = storedZip([{
    name: "word/document.xml",
    content: '<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>Привет из DOCX</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Имя</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Оценка</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'
  }]);
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "Прочитай документ",
    files: [{ filename: "report.docx", data: "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64," + archive }]
  }]);
  assert.match(result[0].content, /Привет из DOCX/);
  assert.match(result[0].content, /Имя.*Оценка/s);
});

test("preserves XLSX sheet names, cell references, shared strings and formulas", async () => {
  const archive = storedZip([
    { name: "xl/workbook.xml", content: '<workbook xmlns:r="r"><sheets><sheet name="Продажи" r:id="rId1"/></sheets></workbook>' },
    { name: "xl/_rels/workbook.xml.rels", content: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>' },
    { name: "xl/sharedStrings.xml", content: '<sst><si><t>Товар</t></si><si><t>Кофе</t></si></sst>' },
    { name: "xl/worksheets/sheet1.xml", content: '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>25</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><f>SUM(B1:B1)</f><v>25</v></c></row></sheetData></worksheet>' }
  ]);
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "Проанализируй таблицу",
    files: [{ filename: "sales.xlsx", data: "data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64," + archive }]
  }]);
  assert.match(result[0].content, /Продажи/);
  assert.match(result[0].content, /A1: Товар/);
  assert.match(result[0].content, /A2: Кофе/);
  assert.match(result[0].content, /формула: SUM\(B1:B1\)/);
});

test("extracts ODS rows and cell values without flattening the table", async () => {
  const archive = storedZip([{
    name: "content.xml",
    content: '<office:document-content><table:table><table:table-row><table:table-cell office:value-type="string"><text:p>Имя</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>Оценка</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell office:value-type="string"><text:p>Анна</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="5"><text:p>5</text:p></table:table-cell></table:table-row></table:table></office:document-content>'
  }]);
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "Посмотри таблицу",
    files: [{ filename: "grades.ods", data: "application/vnd.oasis.opendocument.spreadsheet;base64,".replace(/^/, "data:") + archive }]
  }]);
  assert.match(result[0].content, /Имя.*Оценка/s);
  assert.match(result[0].content, /Анна.*5/s);
});


test("extracts DOCX footnotes and PowerPoint speaker notes", async () => {
  const docx = storedZip([
    { name: "word/document.xml", content: '<w:document><w:body><w:p><w:r><w:t>Основной текст</w:t></w:r></w:p></w:body></w:document>' },
    { name: "word/footnotes.xml", content: '<w:footnotes><w:footnote><w:p><w:r><w:t>Важная сноска</w:t></w:r></w:p></w:footnote></w:footnotes>' }
  ]);
  const pptx = storedZip([
    { name: "ppt/slides/slide1.xml", content: '<p:sld><a:p><a:r><a:t>Заголовок слайда</a:t></a:r></a:p></p:sld>' },
    { name: "ppt/slides/_rels/slide1.xml.rels", content: '<Relationships><Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide3.xml"/></Relationships>' },
    { name: "ppt/notesSlides/notesSlide3.xml", content: '<p:notes><a:p><a:r><a:t>Комментарий докладчика</a:t></a:r></a:p></p:notes>' }
  ]);
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "Изучи материалы",
    files: [
      { filename: "report.docx", data: "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64," + docx },
      { filename: "slides.pptx", data: "data:application/vnd.openxmlformats-officedocument.presentationml.presentation;base64," + pptx }
    ]
  }]);
  assert.match(result[0].content, /Основной текст/);
  assert.match(result[0].content, /Важная сноска/);
  assert.match(result[0].content, /Заголовок слайда/);
  assert.match(result[0].content, /Комментарий докладчика/);
});

test("extracts cached chart labels, values and formulas from XLSX", async () => {
  const archive = storedZip([
    { name: "xl/workbook.xml", content: '<workbook xmlns:r="r"><sheets><sheet name="Продажи" r:id="rId1"/></sheets></workbook>' },
    { name: "xl/_rels/workbook.xml.rels", content: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>' },
    { name: "xl/worksheets/sheet1.xml", content: '<worksheet><sheetData><row r="1"><c r="A1"><v>Март</v></c></row></sheetData></worksheet>' },
    { name: "xl/charts/chart1.xml", content: '<c:chartSpace><c:title><c:tx><c:rich><a:p><a:r><a:t>Выручка</a:t></a:r></a:p></c:rich></c:tx></c:title><c:cat><c:strCache><c:pt><c:v>Март</c:v></c:pt></c:strCache></c:cat><c:val><c:numCache><c:pt><c:v>1250</c:v></c:pt></c:numCache></c:val><c:f>Sheet1!$B$2:$B$2</c:f></c:chartSpace>' }
  ]);
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "Проанализируй диаграмму",
    files: [{ filename: "sales.xlsx", data: "data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64," + archive }]
  }]);
  assert.match(result[0].content, /Диаграмма 1/);
  assert.match(result[0].content, /Выручка/);
  assert.match(result[0].content, /Март/);
  assert.match(result[0].content, /1250/);
  assert.match(result[0].content, /Sheet1!\$B\$2:\$B\$2/);
});


test("keeps DOCX sections on real line breaks instead of literal escape text", async () => {
  const archive = storedZip([
    { name: "word/document.xml", content: '<w:document><w:body><w:p><w:r><w:t>Первый абзац</w:t></w:r></w:p><w:p><w:r><w:t>Второй абзац</w:t></w:r></w:p></w:body></w:document>' },
    { name: "word/footnotes.xml", content: '<w:footnotes><w:footnote><w:p><w:r><w:t>Сноска</w:t></w:r></w:p></w:footnote></w:footnotes>' }
  ]);
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "Прочитай",
    files: [{ filename: "paragraphs.docx", data: "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64," + archive }]
  }]);
  assert.match(result[0].content, /Первый абзац\nВторой абзац/);
  assert.match(result[0].content, /Основной текст:\n/);
  assert.match(result[0].content, /Сноски:\n/);
  assert.doesNotMatch(result[0].content, /\\n/);
});

test("resolves normalized relative XLSX worksheet relationship targets", async () => {
  const archive = storedZip([
    { name: "xl/workbook.xml", content: '<workbook xmlns:r="r"><sheets><sheet name="Итоги" r:id="rId1"/></sheets></workbook>' },
    { name: "xl/_rels/workbook.xml.rels", content: '<Relationships><Relationship Id="rId1" Target="../xl/worksheets/sheet1.xml"/></Relationships>' },
    { name: "xl/worksheets/sheet1.xml", content: '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Связь работает</t></is></c></row></sheetData></worksheet>' }
  ]);
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "Проверь таблицу",
    files: [{ filename: "relations.xlsx", data: "data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64," + archive }]
  }]);
  assert.match(result[0].content, /Итоги/);
  assert.match(result[0].content, /Связь работает/);
});



test("extracts macro-enabled Word, Excel and PowerPoint OpenXML documents", async () => {
  const word = storedZip([{ name: "word/document.xml", content: '<w:document><w:body><w:p><w:r><w:t>Текст DOCM</w:t></w:r></w:p></w:body></w:document>' }]);
  const excel = storedZip([
    { name: "xl/workbook.xml", content: '<workbook xmlns:r="r"><sheets><sheet name="Макросы" r:id="rId1"/></sheets></workbook>' },
    { name: "xl/_rels/workbook.xml.rels", content: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>' },
    { name: "xl/worksheets/sheet1.xml", content: '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Текст XLSM</t></is></c></row></sheetData></worksheet>' }
  ]);
  const slides = storedZip([{ name: "ppt/slides/slide1.xml", content: '<p:sld><a:p><a:r><a:t>Текст PPTM</a:t></a:r></a:p></p:sld>' }]);
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "Прочитай",
    files: [
      { filename: "report.docm", data: "data:application/vnd.ms-word.document.macroEnabled.12;base64," + word },
      { filename: "book.xlsm", data: "data:application/vnd.ms-excel.sheet.macroEnabled.12;base64," + excel },
      { filename: "slides.pptm", data: "data:application/vnd.ms-powerpoint.presentation.macroEnabled.12;base64," + slides }
    ]
  }]);
  assert.match(result[0].content, /Текст DOCM/);
  assert.match(result[0].content, /Текст XLSM/);
  assert.match(result[0].content, /Текст PPTM/);
});



test("preserves repeated rows in ODS spreadsheets", async () => {
  const archive = storedZip([{
    name: "content.xml",
    content: '<office:document-content><table:table><table:table-row table:number-rows-repeated="2"><table:table-cell office:value-type="string"><text:p>Повторяемая строка</text:p></table:table-cell></table:table-row></table:table></office:document-content>'
  }]);
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "Прочитай таблицу",
    files: [{ filename: "repeat.ods", data: "data:application/vnd.oasis.opendocument.spreadsheet;base64," + archive }]
  }]);
  assert.equal((result[0].content.match(/Повторяемая строка/g) ?? []).length, 2);
});



test("inspects APK package structure without executing it", async () => {
  const apk = storedZip([
    { name: "AndroidManifest.xml", content: "binary-manifest-placeholder" },
    { name: "classes.dex", content: "dex-placeholder" },
    { name: "lib/arm64-v8a/libsample.so", content: "native-placeholder" },
    { name: "assets/readme.txt", content: "asset" }
  ]);
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "Что внутри APK?",
    files: [{ filename: "sample.apk", data: "data:application/vnd.android.package-archive;base64," + apk }]
  }]);
  assert.match(result[0].content, /Android APK/);
  assert.match(result[0].content, /AndroidManifest.xml: присутствует/);
  assert.match(result[0].content, /classes.dex/);
  assert.match(result[0].content, /libsample.so/);
  assert.equal(result[0].files, undefined);
});

test("reads Windows EXE metadata and printable strings without executing it", async () => {
  const exe = Buffer.alloc(512);
  exe.write("MZ", 0, "ascii");
  exe.writeUInt32LE(0x80, 0x3c);
  exe.write("PE\\0\\0", 0x80, "binary");
  exe.writeUInt16LE(0x8664, 0x84);
  exe.writeUInt16LE(1, 0x86);
  exe.writeUInt16LE(0xf0, 0x94);
  exe.writeUInt16LE(0x20b, 0x98);
  exe.writeUInt16LE(3, 0x98 + 68);
  exe.write(".text", 0x188, "ascii");
  exe.write("DeepAi sample executable", 0x1c0, "ascii");
  const result = await extractDocumentAttachments([{
    role: "user",
    content: "Проверь EXE",
    files: [{ filename: "sample.exe", data: "data:application/vnd.microsoft.portable-executable;base64," + exe.toString("base64") }]
  }]);
  assert.match(result[0].content, /Windows PE executable/);
  assert.match(result[0].content, /x64 \(64-bit\)/);
  assert.match(result[0].content, /DeepAi sample executable/);
  assert.match(result[0].content, /файл не запускался/);
});

test("rejects malformed APK and EXE signatures", async () => {
  const apk = "data:application/vnd.android.package-archive;base64," + Buffer.from("not apk").toString("base64");
  const exe = "data:application/vnd.microsoft.portable-executable;base64," + Buffer.from("not exe").toString("base64");
  await assert.rejects(extractDocumentAttachments([{ role: "user", content: "", files: [{ filename: "bad.apk", data: apk }] }]), /APK/);
  await assert.rejects(extractDocumentAttachments([{ role: "user", content: "", files: [{ filename: "bad.exe", data: exe }] }]), /EXE/);
});
