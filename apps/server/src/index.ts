import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import OpenAI from "openai";
import { Bot } from "grammy";
import { z } from "zod";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const app = express();
app.set("trust proxy", 1);
const port = Number(process.env.PORT ?? 3000);
const model = process.env.OPENAI_MODEL || "gpt-6.3-astra";
const apiKey = process.env.OPENAI_API_KEY;
const openai = apiKey ? new OpenAI({ apiKey }) : null;

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: process.env.CORS_ORIGIN?.split(",") ?? true }));
app.use(express.json({ limit: "1mb" }));
app.use("/api/chat", rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: "draft-8", legacyHeaders: false }));

const messageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1).max(20000)
});
const chatSchema = z.object({
  messages: z.array(messageSchema).min(1).max(60)
});

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "deepai-api",
    model,
    openaiConfigured: Boolean(openai),
    telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN)
  });
});

async function generateReply(messages: Array<{ role: "user" | "assistant"; content: string }>) {
  if (!openai) throw new Error("OPENAI_API_KEY is not configured on the server");
  const response = await openai.responses.create({
    model,
    input: messages.map((message) => ({
      role: message.role,
      content: [{ type: "input_text" as const, text: message.content }]
    }))
  });
  return response.output_text?.trim() || "Не удалось получить текстовый ответ. Попробуйте ещё раз.";
}

app.post("/api/chat", async (req, res) => {
  const parsed = chatSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Некорректный формат сообщений" });
  try {
    const reply = await generateReply(parsed.data.messages);
    res.json({ reply, model });
  } catch (error) {
    console.error("Chat request failed:", error);
    const message = error instanceof Error ? error.message : "Unknown server error";
    res.status(503).json({ error: message.includes("OPENAI_API_KEY") ? message : "Сервис ИИ временно недоступен" });
  }
});

const telegramToken = process.env.TELEGRAM_BOT_TOKEN;
const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
if (telegramToken) {
  const bot = new Bot(telegramToken);
  bot.on("message:text", async (ctx) => {
    const text = ctx.message.text.trim();
    if (!text || text.startsWith("/start")) {
      await ctx.reply("Привет! Я DeepAi на базе GPT-6.3 Astra. Напиши свой вопрос.");
      return;
    }
    await ctx.replyWithChatAction("typing");
    try {
      const reply = await generateReply([{ role: "user", content: text }]);
      await ctx.reply(reply);
    } catch (error) {
      console.error("Telegram request failed:", error);
      await ctx.reply("Сейчас не удалось получить ответ. Попробуй немного позже.");
    }
  });

  app.post("/api/telegram/webhook", async (req, res) => {
    if (webhookSecret && req.header("x-telegram-bot-api-secret-token") !== webhookSecret) {
      return res.sendStatus(401);
    }
    try {
      await bot.handleUpdate(req.body);
      res.sendStatus(200);
    } catch (error) {
      console.error("Telegram webhook failed:", error);
      res.sendStatus(500);
    }
  });
}

const webDist = resolve(process.cwd(), "apps/web/dist");
if (existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get("/{*splat}", (_req, res) => res.sendFile(resolve(webDist, "index.html")));
}

app.listen(port, "0.0.0.0", () => {
  console.log(`DeepAi server listening on port ${port}; model=${model}`);
});
