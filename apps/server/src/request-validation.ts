import { z } from "zod";

function isValidBase64DataUrl(value: string, mimePattern: RegExp, maxBytes: number) {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || !mimePattern.test(match[1].toLowerCase())) return false;
  const encoded = match[2];
  if (encoded.length % 4 !== 0) return false;
  const decoded = Buffer.from(encoded, "base64");
  return decoded.length <= maxBytes && decoded.toString("base64") === encoded;
}

export const imageGenerationSchema = z.object({
  prompt: z.string().trim().min(1).max(2048)
});

export const messageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().max(20000),
  images: z.array(z.string().max(5_600_000).refine((value) => isValidBase64DataUrl(value, /^image\/(?:png|jpeg|webp|bmp|gif|tiff)$/, 4 * 1024 * 1024))).max(4).optional(),
  files: z.array(z.object({
    filename: z.string().min(1).max(120).regex(/^[\p{L}\p{N} _().-]+\.(?:pdf|txt|rtf|doc|xls|ppt|docx|docm|dotx|dotm|xlsx|xlsm|xltx|xltm|pptx|pptm|potx|potm|ppsx|ppsm|odt|ods|odp|png|jpg|jpeg|webp|bmp|gif|tif|tiff|csv|tsv|md|json|xml|html?|ya?ml|zip|py|js|jsx|ts|tsx|css|sql|java|c|h|cpp|hpp|go|rs|sh|toml|ini|log|env|properties|bat|ps1|php|rb|swift|kt|cs|r|tex|vue|svelte|ipynb|apk|exe)$/iu),
    data: z.string().max(140_000_000).refine((value) => isValidBase64DataUrl(value, /^(?:application\/[a-z0-9.+-]+|text\/[a-z0-9.+-]+|image\/(?:png|jpeg|webp|bmp|gif|tiff))$/, 100 * 1024 * 1024))
  }).superRefine((file, context) => {
    const extension = file.filename.split(".").pop()?.toLowerCase() ?? "";
    const mime = file.data.slice(5, file.data.indexOf(";")).toLowerCase();
    const encoded = file.data.slice(file.data.indexOf(",") + 1);
    const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
    const fileBytes = Math.floor(encoded.length * 3 / 4) - padding;
    const maxFileBytes = extension === "apk" || extension === "exe" ? 100 * 1024 * 1024 : 4 * 1024 * 1024;
    if (fileBytes > maxFileBytes) context.addIssue({ code: z.ZodIssueCode.custom, message: "Attachment exceeds the per-file size limit" });
    const officeMime: Record<string, string> = {
      doc: "application/msword",
      xls: "application/vnd.ms-excel",
      ppt: "application/vnd.ms-powerpoint",
      docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      docm: "application/vnd.ms-word.document.macroEnabled.12",
      dotx: "application/vnd.openxmlformats-officedocument.wordprocessingml.template",
      dotm: "application/vnd.ms-word.template.macroEnabled.12",
      xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
      xltx: "application/vnd.openxmlformats-officedocument.spreadsheetml.template",
      xltm: "application/vnd.ms-excel.template.macroEnabled.12",
      pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      pptm: "application/vnd.ms-powerpoint.presentation.macroEnabled.12",
      potx: "application/vnd.openxmlformats-officedocument.presentationml.template",
      potm: "application/vnd.ms-powerpoint.template.macroEnabled.12",
      ppsx: "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
      ppsm: "application/vnd.ms-powerpoint.slideshow.macroEnabled.12",
      odt: "application/vnd.oasis.opendocument.text",
      ods: "application/vnd.oasis.opendocument.spreadsheet",
      odp: "application/vnd.oasis.opendocument.presentation"
    };
    const allowed = extension === "apk" ? ["application/vnd.android.package-archive", "application/zip", "application/octet-stream"].includes(mime)
      : extension === "exe" ? ["application/vnd.microsoft.portable-executable", "application/x-msdownload", "application/octet-stream"].includes(mime)
      : ["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff"].includes(extension) ? (extension === "png" ? mime === "image/png" : extension === "webp" ? mime === "image/webp" : extension === "bmp" ? mime === "image/bmp" : extension === "gif" ? mime === "image/gif" : extension === "tif" || extension === "tiff" ? mime === "image/tiff" : mime === "image/jpeg")
      : extension === "pdf" ? mime === "application/pdf"
      : extension === "zip" ? ["application/zip", "application/x-zip-compressed"].includes(mime)
      : officeMime[extension] ? mime === officeMime[extension].toLowerCase()
      : extension === "json" || extension === "ipynb" ? ["application/json", "text/json", "text/plain"].includes(mime)
      : extension === "csv" ? ["text/csv", "application/csv", "text/plain", "application/vnd.ms-excel"].includes(mime)
      : extension === "tsv" ? ["text/tab-separated-values", "text/plain"].includes(mime)
      : extension === "xml" ? ["application/xml", "text/xml", "text/plain"].includes(mime)
      : extension === "html" || extension === "htm" ? ["text/html", "application/xhtml+xml", "text/plain"].includes(mime)
      : extension === "yaml" || extension === "yml" ? ["application/yaml", "text/yaml", "application/x-yaml", "text/plain"].includes(mime)
      : extension === "rtf" ? ["application/rtf", "text/rtf", "text/plain"].includes(mime)
      : mime.startsWith("text/") || ["application/javascript", "application/x-javascript", "application/sql", "application/toml"].includes(mime);
    if (!allowed) context.addIssue({ code: z.ZodIssueCode.custom, message: "File extension does not match its MIME type" });
  })).max(4).optional(),
  audio: z.object({
    data: z.string().max(22_400_000).refine((value) => isValidBase64DataUrl(value, /^audio\/(?:mpeg|mp4|wav|webm|ogg|pcm)$/, 16 * 1024 * 1024)),
    sampleRate: z.number().int().min(8000).max(48000).optional()
  }).refine((audio) => audio.data.startsWith("data:audio/pcm;") ? Boolean(audio.sampleRate) : audio.sampleRate === undefined).optional(),
  video: z.object({
    filename: z.string().min(1).max(120).regex(/^[\p{L}\p{N} _().-]+\.mp4$/iu),
    data: z.string().max(16_800_000).refine((value) => isValidBase64DataUrl(value, /^video\/mp4$/, 12 * 1024 * 1024))
  }).optional()
}).superRefine((message, context) => {
  if (message.images?.length || message.audio || message.video) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "This DeepAi configuration supports text and office documents; image, audio and video understanding are not enabled" });
  }
  if (message.role === "assistant" && message.files?.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Attachments are only supported on user messages" });
  }
}).refine((message) => message.content.trim().length > 0 || Boolean(message.files?.length), "Message must contain text or a supported attachment");

function validateConversationAttachments(messages: z.infer<typeof messageSchema>[], context: z.RefinementCtx) {
  const videoCount = messages.filter((message) => message.video).length;
  if (videoCount > 1) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Only one video can be processed per request" });
  }
  const encodedData = messages.flatMap((message) => [
    ...(message.images ?? []),
    ...(message.files ?? []).map((file) => file.data),
    ...(message.audio ? [message.audio.data] : []),
    ...(message.video ? [message.video.data] : [])
  ]);
  const totalBytes = encodedData.reduce((total, value) => {
    const comma = value.indexOf(",");
    if (comma < 0) return total;
    const base64 = value.slice(comma + 1);
    const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
    return total + Math.floor(base64.length * 3 / 4) - padding;
  }, 0);
  if (totalBytes > 100 * 1024 * 1024) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Combined attachments exceed the 100 MiB request limit" });
  }
}

export const conversationMessagesSchema = z.array(messageSchema).max(60).superRefine(validateConversationAttachments);
export const chatSchema = z.object({
  model: z.string().min(1).max(160).optional(),
  webSearch: z.boolean().optional(),
  codeInterpreter: z.boolean().optional(),
  thinkingMode: z.boolean().optional(),
  messages: z.array(messageSchema).min(1).max(60)
}).superRefine((payload, context) => {
  validateConversationAttachments(payload.messages, context);
  if (payload.messages[payload.messages.length - 1]?.role !== "user") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["messages"], message: "The latest chat message must be from the user" });
  }
});

export type ChatMessage = z.infer<typeof messageSchema>;
