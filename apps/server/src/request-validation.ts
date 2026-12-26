import { z } from "zod";

export const messageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().max(20000),
  images: z.array(z.string().max(5_600_000).refine((value) => /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) && Math.floor((value.length - value.indexOf(",") - 1) * 3 / 4) <= 4 * 1024 * 1024)).max(4).optional(),
  files: z.array(z.object({
    filename: z.string().min(1).max(120).regex(/^[A-Za-z0-9 _().-]+\\.(?:pdf|txt|md|csv|json)$/i),
    data: z.string().max(5_600_000).refine((value) => /^data:(?:application\\/pdf|text\\/plain|text\\/markdown|text\\/csv|application\\/json);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) && Math.floor((value.length - value.indexOf(",") - 1) * 3 / 4) <= 4 * 1024 * 1024)
  }).superRefine((file, context) => {
    const extension = file.filename.split(".").pop()?.toLowerCase();
    const mime = file.data.slice(5, file.data.indexOf(";"));
    const expectedMime: Record<string, string> = {
      pdf: "application/pdf",
      txt: "text/plain",
      md: "text/markdown",
      csv: "text/csv",
      json: "application/json"
    };
    if (extension && expectedMime[extension] !== mime) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "File extension does not match its MIME type" });
    }
  })).max(2).optional(),
  audio: z.object({
    data: z.string().max(22_400_000).refine((value) => /^data:audio\/(?:mpeg|mp4|wav|webm|ogg|pcm);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) && Math.floor((value.length - value.indexOf(",") - 1) * 3 / 4) <= 16 * 1024 * 1024),
    sampleRate: z.number().int().min(8000).max(48000).optional()
  }).refine((audio) => audio.data.startsWith("data:audio/pcm;") ? Boolean(audio.sampleRate) : audio.sampleRate === undefined).optional(),
  video: z.object({
    filename: z.string().min(1).max(120).regex(/^[A-Za-z0-9 _().-]+\.mp4$/i),
    data: z.string().max(16_800_000).refine((value) => /^data:video\/mp4;base64,[A-Za-z0-9+/]+={0,2}$/.test(value) && Math.floor((value.length - value.indexOf(",") - 1) * 3 / 4) <= 12 * 1024 * 1024)
  }).optional()
}).refine((message) => message.content.trim().length > 0 || Boolean(message.images?.length) || Boolean(message.files?.length) || Boolean(message.audio) || Boolean(message.video), "Message must contain text or an attachment").refine((message) => !(message.images?.length || message.files?.length || message.audio || message.video) || message.role === "user", "Attachments are only supported on user messages");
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
    return total + (comma >= 0 ? Math.floor((value.length - comma - 1) * 3 / 4) : 0);
  }, 0);
  if (totalBytes > 32 * 1024 * 1024) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Combined attachments exceed the 32 MiB request limit" });
  }
}

export const conversationMessagesSchema = z.array(messageSchema).max(60).superRefine(validateConversationAttachments);
export const chatSchema = z.object({
  messages: z.array(messageSchema).min(1).max(60)
}).superRefine((payload, context) => validateConversationAttachments(payload.messages, context));

export type ChatMessage = z.infer<typeof messageSchema>;
