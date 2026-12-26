import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import OpenAI, { toFile } from "openai";
import { Bot } from "grammy";
import { z } from "zod";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { reserveDailyTokenBudget, resetDailyTokenUsage, estimateInputTokens, fitConversationToInputBudget, toResponsesInput, getAssistantInstructions, getAssistantTools } from "./assistant-engine.js";
import { BoundedCache } from "./bounded-cache.js";
import { ConcurrencyGate } from "./concurrency-gate.js";
import { createOwnerToken, createSessionToken, verifyOwnerToken, verifySessionToken } from "./session-security.js";
import { loadModelRegistry, resolveRequestedModel } from "./model-registry.js";
import { createAccountSessionToken, createAdminSessionToken, hashPassword, isValidEmail, normalizeEmail, verifyAccountSessionToken, getAccountSessionVersion, verifyAdminSessionToken, verifyAdminUnlockCode, verifyPassword } from "./account-security.js";
import { chatSchema, conversationMessagesSchema, messageSchema, type ChatMessage } from "./request-validation.js";

const app = express();
app.set("trust proxy", 1);
app.use((_req, res, next) => {
  const requestId = randomUUID();
  res.locals.requestId = requestId;
  res.setHeader("X-Request-ID", requestId);
  next();
});
const port = Number(process.env.PORT ?? 3000);
const modelRegistry = loadModelRegistry(
  process.env.DEEPAI_MODEL_REGISTRY,
  process.env.OPENAI_MODEL || "gpt-6.3-astra",
  process.env.DEEPAI_DEFAULT_MODEL
);
const model = modelRegistry.activeModel.id;
const reasoningEffort = z.enum(["low", "medium", "high", "xhigh", "max"]).catch("high").parse(process.env.OPENAI_REASONING_EFFORT);
const apiKey = process.env.OPENAI_API_KEY;
const openaiTimeoutMs = positiveInt(process.env.OPENAI_TIMEOUT_MS, 180_000);
const openaiMaxRetries = nonNegativeInt(process.env.OPENAI_MAX_RETRIES, 2);
const openai = apiKey ? new OpenAI({ apiKey, timeout: openaiTimeoutMs, maxRetries: openaiMaxRetries }) : null;
const accessPassword = process.env.APP_ACCESS_PASSWORD;
const accountAuthEnabled = Boolean(process.env.DATABASE_URL);
const adminUnlockCode = process.env.ADMIN_UNLOCK_CODE;
const configuredSessionSecret = process.env.SESSION_SECRET;
if (accessPassword && accessPassword.length > 256) {
  throw new Error("APP_ACCESS_PASSWORD must not exceed 256 characters");
}
if (process.env.NODE_ENV === "production" && !process.env.DATABASE_URL && (!accessPassword || accessPassword.length < 12)) {
  throw new Error("APP_ACCESS_PASSWORD must contain at least 12 characters in production");
}
if (process.env.NODE_ENV === "production" && (!configuredSessionSecret || configuredSessionSecret.length < 32)) {
  throw new Error("SESSION_SECRET must contain at least 32 characters in production");
}
const sessionSecret = configuredSessionSecret || randomBytes(32).toString("hex");
const sessionSigningSecret = `${sessionSecret}:${accessPassword ?? ""}`;

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(",") : false }));
function positiveInt(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}
function nonNegativeInt(value: string | undefined, fallback: number) {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback;
}
function logRequestError(scope: string, error: unknown, requestId: string, level: "error" | "warn" = "error") {
  const candidate = error instanceof Error ? error : new Error("Unknown error");
  const status = typeof error === "object" && error !== null && "status" in error
    ? Number((error as { status?: unknown }).status)
    : undefined;
  console[level](JSON.stringify({
    level,
    scope,
    requestId,
    errorName: candidate.name.slice(0, 80),
    ...(typeof status === "number" && Number.isInteger(status) && status > 0 ? { status } : {})
  }));
}
const limits = {
  perMinute: positiveInt(process.env.REQUESTS_PER_MINUTE, 30),
  perDay: positiveInt(process.env.DAILY_REQUEST_LIMIT, 500),
  dailyInputTokens: positiveInt(process.env.DAILY_INPUT_TOKEN_LIMIT, 1_000_000),
  dailyOutputTokens: positiveInt(process.env.DAILY_OUTPUT_TOKEN_LIMIT, 250_000),
  inputTokens: positiveInt(process.env.MAX_INPUT_TOKENS, 32_000),
  outputTokens: positiveInt(process.env.MAX_OUTPUT_TOKENS, 8_000),
  concurrent: positiveInt(process.env.MAX_CONCURRENT_GENERATIONS, 3),
  globalConcurrent: positiveInt(process.env.MAX_GLOBAL_CONCURRENT_GENERATIONS, 5),
  telegramConcurrent: positiveInt(process.env.MAX_CONCURRENT_TELEGRAM_GENERATIONS, 20)
};
const chatRateLimiter = rateLimit({ windowMs: 60_000, limit: limits.perMinute, standardHeaders: "draft-8", legacyHeaders: false });

function getSessionToken(req: express.Request) {
  const cookie = req.headers.cookie ?? "";
  const match = cookie.match(/(?:^|;\s*)deepai_session=([^;]+)/);
  return match?.[1] ?? "";
}

function getAccountId(req: express.Request) {
  const cookie = req.headers.cookie ?? "";
  const token = cookie.match(/(?:^|;\s*)deepai_account=([^;]+)/)?.[1] ?? "";
  return verifyAccountSessionToken(token, sessionSecret);
}

function isAuthenticated(req: express.Request) {
  if (getAccountId(req)) return true;
  if (accessPassword) return verifySessionToken(getSessionToken(req), sessionSigningSecret);
  return !accountAuthEnabled;
}

function getOwnerId(req: express.Request) {
  const cookie = req.headers.cookie ?? "";
  const match = cookie.match(/(?:^|;\s*)deepai_owner=([^;]+)/);
  return verifyOwnerToken(match?.[1] ?? "", sessionSecret);
}

function createOwnerCookie() {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `deepai_owner=${createOwnerToken(sessionSecret)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure}`;
}

function ensureOwnerCookie(req: express.Request, res: express.Response) {
  const existingOwnerId = getOwnerId(req);
  if (existingOwnerId) {
    res.locals.ownerId = existingOwnerId;
    return;
  }
  const ownerCookie = createOwnerCookie();
  const ownerId = verifyOwnerToken(ownerCookie.match(/deepai_owner=([^;]+)/)?.[1] ?? "", sessionSecret);
  if (ownerId) res.locals.ownerId = ownerId;
  res.append("Set-Cookie", ownerCookie);
}

const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: "draft-8", legacyHeaders: false });
const conversationWriteLimiter = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: "draft-8", legacyHeaders: false });

const adminUnlockLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 5, standardHeaders: "draft-8", legacyHeaders: false });
function getAdminSessionToken(req: express.Request) {
  const cookie = req.headers.cookie ?? "";
  return cookie.match(/(?:^|;\s*)deepai_admin=([^;]+)/)?.[1] ?? "";
}
function isAdminAuthenticated(req: express.Request) {
  // Admin privileges require both a valid user login and a separate short-lived admin session.
  return isAuthenticated(req) && verifyAdminSessionToken(getAdminSessionToken(req), sessionSecret);
}

app.post("/api/admin/unlock", express.json({ limit: "16kb" }), adminUnlockLimiter, async (req, res) => {
  if (!isAuthenticated(req) || !await accountIsActive(req)) return res.status(401).json({ error: "Сначала войдите в активный аккаунт DeepAi" });
  const code = typeof req.body?.code === "string" ? req.body.code : "";
  if (!verifyAdminUnlockCode(code, adminUnlockCode)) {
    return res.status(403).json({ error: "Неверный код доступа или администрирование не настроено" });
  }
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  const cookie = `deepai_admin=${createAdminSessionToken(sessionSecret)}; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=1800${secure}`;
  res.setHeader("Set-Cookie", cookie);
  res.json({ ok: true, expiresInSeconds: 1800 });
});

app.get("/api/admin/status", async (req, res) => {
  res.json({ authenticated: isAdminAuthenticated(req) && await accountIsActive(req), configured: Boolean(adminUnlockCode) });
});

app.post("/api/admin/lock", (_req, res) => {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `deepai_admin=; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=0${secure}`);
  res.json({ ok: true });
});

async function accountIsActive(req: express.Request) {
  const accountId = getAccountId(req);
  if (!accountId) return true;
  if (!database || !await databaseReady) return false;
  const cookie = req.headers.cookie ?? "";
  const token = cookie.match(/(?:^|;\s*)deepai_account=([^;]+)/)?.[1] ?? "";
  const tokenVersion = getAccountSessionVersion(token, sessionSecret);
  if (tokenVersion === null) return false;
  try {
    const result = await database.query("SELECT session_version FROM deepai_users WHERE id = $1 AND status = 'active' LIMIT 1", [accountId]);
    return result.rows[0] !== undefined && Number(result.rows[0].session_version) === tokenVersion;
  } catch {
    return false;
  }
}

async function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!isAdminAuthenticated(req)) return res.status(403).json({ error: "Требуется подтверждение прав администратора" });
  if (!await accountIsActive(req)) return res.status(401).json({ error: "Аккаунт недоступен" });
  return next();
}


app.get("/api/auth/status", async (req, res) => {
  res.json({ required: Boolean(accessPassword || accountAuthEnabled), authenticated: isAuthenticated(req) && await accountIsActive(req), mode: accountAuthEnabled ? "accounts" : "shared-password" });
});

app.post("/api/auth/login", express.json({ limit: "16kb" }), loginLimiter, async (req, res) => {
  const email = typeof req.body?.email === "string" ? normalizeEmail(req.body.email) : "";
  const password = typeof req.body?.password === "string" && req.body.password.length <= 256 ? req.body.password : "";
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  if (accountAuthEnabled && database && await databaseReady && email && password) {
    if (!isValidEmail(email)) return res.status(400).json({ error: "Проверьте адрес электронной почты" });
    try {
      const result = await database.query("SELECT id, password_hash, session_version FROM deepai_users WHERE email = $1 AND status = 'active' LIMIT 1", [email]);
      const user = result.rows[0] as { id?: string; password_hash?: string; session_version?: number } | undefined;
      if (!user?.id || !user.password_hash || !(await verifyPassword(password, user.password_hash))) {
        return res.status(401).json({ error: "Неверная почта или пароль" });
      }
      const accountCookie = "deepai_account=" + createAccountSessionToken(user.id, sessionSecret, Date.now(), Number(user.session_version) || 0) + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800" + secure;
      res.setHeader("Set-Cookie", accountCookie);
      return res.json({ ok: true, account: true });
    } catch (error) {
      logRequestError("auth.login", error, res.locals.requestId);
      return res.status(503).json({ error: "Не удалось выполнить вход. Попробуйте позже." });
    }
  }
  if (!accessPassword) return res.status(503).json({ error: "Регистрация аккаунтов требует подключённой PostgreSQL" });
  const provided = Buffer.from(password);
  const expected = Buffer.from(accessPassword);
  const valid = provided.length === expected.length && timingSafeEqual(provided, expected);
  if (!valid) return res.status(401).json({ error: "Неверный пароль" });
  const sessionCookie = "deepai_session=" + createSessionToken(sessionSigningSecret) + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800" + secure;
  const cookies = [sessionCookie];
  if (!getOwnerId(req)) cookies.push(createOwnerCookie());
  res.setHeader("Set-Cookie", cookies);
  res.json({ ok: true, account: false });
});

app.post("/api/auth/register", express.json({ limit: "16kb" }), loginLimiter, async (req, res) => {
  if (!database || !await databaseReady) return res.status(503).json({ error: "Регистрация временно недоступна: база данных не подключена" });
  const email = typeof req.body?.email === "string" ? normalizeEmail(req.body.email) : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!isValidEmail(email)) return res.status(400).json({ error: "Укажите корректный адрес электронной почты" });
  if (password.length < 10 || password.length > 256) return res.status(400).json({ error: "Пароль должен содержать от 10 до 256 символов" });
  try {
    const passwordHash = await hashPassword(password);
    const result = await database.query("INSERT INTO deepai_users (email, password_hash) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING RETURNING id, session_version", [email, passwordHash]);
    const user = result.rows[0] as { id?: string; session_version?: number } | undefined;
    if (!user?.id) return res.status(409).json({ error: "Аккаунт с такой почтой уже существует" });
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    const accountCookie = "deepai_account=" + createAccountSessionToken(user.id, sessionSecret, Date.now(), Number(user.session_version) || 0) + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800" + secure;
    res.setHeader("Set-Cookie", accountCookie);
    res.status(201).json({ ok: true, account: true });
  } catch (error) {
    logRequestError("auth.register", error, res.locals.requestId);
    res.status(503).json({ error: "Не удалось создать аккаунт. Попробуйте позже." });
  }
});

app.post("/api/auth/logout", (_req, res) => {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", [
    "deepai_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" + secure,
    "deepai_account=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" + secure,
    "deepai_admin=; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=0" + secure
  ]);
  res.json({ ok: true });
});

app.get("/api/auth/me", async (req, res) => {
  const accountId = getAccountId(req);
  if (!accountId || !database || !await databaseReady || !await accountIsActive(req)) return res.status(401).json({ error: "Требуется активный аккаунт DeepAi" });
  try {
    const result = await database.query("SELECT email, created_at FROM deepai_users WHERE id = $1 AND status = 'active' LIMIT 1", [accountId]);
    const user = result.rows[0] as { email?: string; created_at?: Date | string } | undefined;
    if (!user?.email) return res.status(401).json({ error: "Аккаунт недоступен" });
    return res.json({ email: user.email, createdAt: user.created_at ? new Date(user.created_at).toISOString() : null });
  } catch (error) {
    logRequestError("auth.me", error, res.locals.requestId);
    return res.status(503).json({ error: "Не удалось загрузить данные аккаунта" });
  }
});

app.post("/api/auth/change-password", express.json({ limit: "16kb" }), loginLimiter, async (req, res) => {
  const accountId = getAccountId(req);
  if (!accountId || !database || !await databaseReady || !await accountIsActive(req)) return res.status(401).json({ error: "Требуется активный аккаунт DeepAi" });
  const currentPassword = typeof req.body?.currentPassword === "string" && req.body.currentPassword.length <= 256 ? req.body.currentPassword : "";
  const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
  if (newPassword.length < 10 || newPassword.length > 256) return res.status(400).json({ error: "Новый пароль должен содержать от 10 до 256 символов" });
  try {
    const result = await database.query("SELECT password_hash, session_version FROM deepai_users WHERE id = $1 AND status = 'active' LIMIT 1", [accountId]);
    const user = result.rows[0] as { password_hash?: string; session_version?: number } | undefined;
    if (!user?.password_hash || !(await verifyPassword(currentPassword, user.password_hash))) {
      return res.status(401).json({ error: "Текущий пароль указан неверно" });
    }
    const passwordHash = await hashPassword(newPassword);
    const updated = await database.query("UPDATE deepai_users SET password_hash = $1, session_version = session_version + 1, updated_at = NOW() WHERE id = $2 RETURNING session_version", [passwordHash, accountId]);
    const nextVersion = Number(updated.rows[0]?.session_version);
    if (!Number.isSafeInteger(nextVersion)) throw new Error("Unable to rotate account sessions");
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    const accountCookie = "deepai_account=" + createAccountSessionToken(accountId, sessionSecret, Date.now(), nextVersion) + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800" + secure;
    res.setHeader("Set-Cookie", accountCookie);
    return res.json({ ok: true, message: "Пароль изменён" });
  } catch (error) {
    logRequestError("auth.change_password", error, res.locals.requestId);
    return res.status(503).json({ error: "Не удалось изменить пароль. Попробуйте позже." });
  }
});

async function requireAccess(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!isAuthenticated(req)) return res.status(401).json({ error: "Для продолжения войдите в DeepAi" });
  if (!await accountIsActive(req)) {
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    res.setHeader("Set-Cookie", "deepai_account=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" + secure);
    return res.status(401).json({ error: "Аккаунт приостановлен или недоступен" });
  }
  ensureOwnerCookie(req, res);
  return next();
}

app.use(["/api/chat", "/api/chat/stream"], requireAccess);
app.use("/api/conversations", requireAccess);
app.use("/api/projects", requireAccess);
app.use("/api/preferences", requireAccess);

type UsageRecord = { day: string; requests: number; inputTokens: number; outputTokens: number; reservedInputTokens: number; reservedOutputTokens: number };
const usageByIp = new Map<string, UsageRecord>();
function currentUsageKey(req: express.Request) {
  return req.ip || req.socket.remoteAddress || "unknown";
}
function getUsage(req: express.Request) {
  const key = currentUsageKey(req);
  const day = new Date().toISOString().slice(0, 10);
  let record = usageByIp.get(key);
  if (!record || record.day !== day) {
    record = { day, requests: 0, inputTokens: 0, outputTokens: 0, reservedInputTokens: 0, reservedOutputTokens: 0 };
    usageByIp.set(key, record);
  }
  usageByIp.delete(key);
  usageByIp.set(key, record);
  if (usageByIp.size > 10_000) {
    const oldestInactive = [...usageByIp.entries()].find(([candidateKey, candidate]) =>
      webConcurrency.getActive(candidateKey) === 0 &&
      candidate.reservedInputTokens === 0 &&
      candidate.reservedOutputTokens === 0
    );
    if (oldestInactive) usageByIp.delete(oldestInactive[0]);
  }
  return record;
}
function trackRequestUsage(req: express.Request, res: express.Response, next: express.NextFunction) {
  const record = getUsage(req);
  if (record.requests >= limits.perDay) {
    return res.status(429).json({ error: "Достигнут дневной лимит запросов. Попробуйте завтра." });
  }
  record.requests += 1;
  next();
}
function trackModelUsage(req: express.Request, inputTokens?: number, outputTokens?: number, fallbackInputTokens = 0, fallbackOutputTokens = 0) {
  const record = getUsage(req);
  record.inputTokens += typeof inputTokens === "number" && Number.isFinite(inputTokens) ? inputTokens : fallbackInputTokens;
  record.outputTokens += typeof outputTokens === "number" && Number.isFinite(outputTokens) ? outputTokens : fallbackOutputTokens;
}

const webConcurrency = new ConcurrencyGate(limits.concurrent, limits.globalConcurrent);

app.get("/api/admin/overview", requireAdmin, (_req, res) => {
  res.json({
    model,
    reasoningEffort,
    service: { apiConfigured: Boolean(openai), databaseConfigured: Boolean(database), telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN) },
    limits: {
      requestsPerMinute: limits.perMinute,
      requestsPerDay: limits.perDay,
      dailyInputTokens: limits.dailyInputTokens,
      dailyOutputTokens: limits.dailyOutputTokens,
      maxInputTokens: limits.inputTokens,
      maxOutputTokens: limits.outputTokens,
      concurrentPerVisitor: limits.concurrent,
      concurrentGlobal: limits.globalConcurrent
    },
    adminSessionSeconds: 1800
  });
});

app.get("/api/admin/users", requireAdmin, async (_req, res) => {
  if (!database || !await databaseReady) return res.status(503).json({ error: "Для управления пользователями требуется PostgreSQL" });
  try {
    const result = await database.query("SELECT id, email, status, created_at FROM deepai_users ORDER BY created_at DESC LIMIT 100");
    return res.json({ users: result.rows.map((row) => ({
      id: String(row.id),
      email: String(row.email),
      status: row.status === "suspended" ? "suspended" : "active",
      createdAt: new Date(row.created_at).toISOString()
    })) });
  } catch (error) {
    logRequestError("admin.users", error, res.locals.requestId);
    return res.status(503).json({ error: "Не удалось загрузить пользователей" });
  }
});

app.patch("/api/admin/users/:id", requireAdmin, express.json({ limit: "8kb" }), async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const status = z.enum(["active", "suspended"]).safeParse(req.body?.status);
  if (!id.success || !status.success) return res.status(400).json({ error: "Некорректный пользователь или статус" });
  if (id.data === getAccountId(req)) return res.status(400).json({ error: "Нельзя приостановить собственный аккаунт" });
  if (!database || !await databaseReady) return res.status(503).json({ error: "База данных недоступна" });
  try {
    const result = await database.query("UPDATE deepai_users SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING id, email, status", [status.data, id.data]);
    if (!result.rows[0]) return res.status(404).json({ error: "Пользователь не найден" });
    return res.json({ user: { id: String(result.rows[0].id), email: String(result.rows[0].email), status: result.rows[0].status } });
  } catch (error) {
    logRequestError("admin.users.update", error, res.locals.requestId);
    return res.status(503).json({ error: "Не удалось изменить пользователя" });
  }
});

function limitConcurrentGenerations(req: express.Request, res: express.Response, next: express.NextFunction) {
  const key = req.ip || req.socket.remoteAddress || "unknown";
  const reservation = webConcurrency.acquire(key);
  if (!reservation.ok) {
    return res.status(reservation.reason === "per-key" ? 429 : 503).json({
      error: reservation.reason === "per-key"
        ? "Достигнут лимит одновременных генераций. Дождитесь завершения текущего ответа."
        : "Сервер достиг общего лимита одновременных генераций. Попробуйте позже."
    });
  }
  res.once("finish", reservation.release);
  res.once("close", reservation.release);
  next();
}

function inputWithinLimit(messages: Array<{ role: "user" | "assistant"; content: string; images?: string[]; files?: Array<{ filename: string; data: string }>; audio?: { data: string; sampleRate?: number }; video?: { filename: string; data: string } }>) {
  return estimateInputTokens(messages, getAssistantInstructions(process.env.DEEPAI_SYSTEM_PROMPT)) <= limits.inputTokens;
}


const database = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 5,
      connectionTimeoutMillis: 5000,
      ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false" } : undefined
    })
  : null;
database?.on("error", (error) => logRequestError("database.idle_client", error, "system", "warn"));
const webHistory = new Map<string, Array<{ role: "user" | "assistant"; content: string; images?: string[]; files?: Array<{ filename: string; data: string }>; audio?: { data: string; sampleRate?: number }; video?: { filename: string; data: string } }>>();
const webHistorySizes = new Map<string, number>();
const conversationRetentionDays = positiveInt(process.env.CONVERSATION_RETENTION_DAYS, 90);
const maxWebHistoryEntries = 5_000;
const maxWebHistoryBytes = 50 * 1024 * 1024;
let webHistoryBytes = 0;
function cacheWebHistory(key: string, messages: ChatMessage[]) {
  const size = Buffer.byteLength(JSON.stringify(messages), "utf8");
  if (size > maxWebHistoryBytes) return false;
  const previousSize = webHistorySizes.get(key) ?? 0;
  if (previousSize) {
    webHistory.delete(key);
    webHistorySizes.delete(key);
    webHistoryBytes -= previousSize;
  }
  while (webHistory.size >= maxWebHistoryEntries || webHistoryBytes + size > maxWebHistoryBytes) {
    const oldestKey = webHistory.keys().next().value;
    if (!oldestKey) break;
    webHistoryBytes -= webHistorySizes.get(oldestKey) ?? 0;
    webHistorySizes.delete(oldestKey);
    webHistory.delete(oldestKey);
  }
  webHistory.set(key, messages);
  webHistorySizes.set(key, size);
  webHistoryBytes += size;
  const ownerPrefix = `${key.slice(0, key.indexOf(":") + 1)}`;
  const ownerKeys = [...webHistory.keys()].filter((entryKey) => entryKey.startsWith(ownerPrefix));
  while (ownerKeys.length > 30) {
    const oldestOwnerKey = ownerKeys.shift();
    if (!oldestOwnerKey) break;
    webHistoryBytes = Math.max(0, webHistoryBytes - (webHistorySizes.get(oldestOwnerKey) ?? 0));
    webHistorySizes.delete(oldestOwnerKey);
    webHistory.delete(oldestOwnerKey);
  }
  return true;
}
function deleteCachedWebHistory(key: string) {
  webHistory.delete(key);
  webHistoryBytes = Math.max(0, webHistoryBytes - (webHistorySizes.get(key) ?? 0));
  webHistorySizes.delete(key);
}
function webOwnerKey(req: express.Request, res: express.Response) {
  const accountId = getAccountId(req);
  if (accountId) return createHash("sha256").update("account:" + accountId).digest("hex").slice(0, 24);
  const ownerId = res.locals.ownerId ?? getOwnerId(req);
  if (ownerId) return createHash("sha256").update(ownerId).digest("hex").slice(0, 24);
  return createHash("sha256").update(currentUsageKey(req)).digest("hex").slice(0, 24);
}
function webConversationKey(req: express.Request, id: string, res: express.Response) {
  return `${webOwnerKey(req, res)}:${id}`;
}
const preferenceSchema = z.object({ theme: z.enum(["dark", "light"]), model: z.string().min(1).max(160).optional() });
app.get("/api/preferences", async (req, res) => {
  if (!database || !await databaseReady) return res.json({ theme: "dark", model, persistent: false });
  try {
    const result = await database.query("SELECT theme, model_id FROM deepai_preferences WHERE owner_key = $1 LIMIT 1", [webOwnerKey(req, res)]);
    const storedModel = typeof result.rows[0]?.model_id === "string" ? result.rows[0].model_id : undefined;
    const preferredModel = storedModel && modelRegistry.models.some((item) => item.id === storedModel) ? storedModel : model;
    return res.json({ theme: result.rows[0]?.theme === "light" ? "light" : "dark", model: preferredModel, persistent: true });
  } catch (error) {
    logRequestError("preferences.load", error, res.locals.requestId);
    return res.status(503).json({ error: "Не удалось загрузить настройки" });
  }
});
app.put("/api/preferences", conversationWriteLimiter, express.json({ limit: "8kb" }), async (req, res) => {
  if (!database || !await databaseReady) return res.status(503).json({ error: "Для синхронизации настроек требуется PostgreSQL" });
  const parsed = preferenceSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Некорректные настройки" });
  if (parsed.data.model && !modelRegistry.models.some((item) => item.id === parsed.data.model)) return res.status(400).json({ error: "Выбранная модель не включена в конфигурацию сервера" });
  try {
    await database.query(
      "INSERT INTO deepai_preferences (owner_key, theme, model_id) VALUES ($1, $2, $3) ON CONFLICT (owner_key) DO UPDATE SET theme = EXCLUDED.theme, model_id = COALESCE(EXCLUDED.model_id, deepai_preferences.model_id), updated_at = NOW()",
      [webOwnerKey(req, res), parsed.data.theme, parsed.data.model ?? null]
    );
    return res.json({ ok: true, persistent: true });
  } catch (error) {
    logRequestError("preferences.save", error, res.locals.requestId);
    return res.status(503).json({ error: "Не удалось сохранить настройки" });
  }
});
const conversationIdSchema = z.string().uuid();
const projectSchema = z.object({ id: z.string().uuid(), name: z.string().trim().min(1).max(60), createdAt: z.number().int().positive() });
app.get("/api/projects", async (req, res) => {
  if (!database || !await databaseReady) return res.json({ projects: [], persistent: false });
  try {
    const result = await database.query("SELECT project_id, name, created_at FROM deepai_projects WHERE owner_key = $1 ORDER BY created_at DESC LIMIT 100", [webOwnerKey(req, res)]);
    return res.json({ projects: result.rows.map((row) => ({ id: String(row.project_id), name: String(row.name), createdAt: new Date(row.created_at).getTime() })), persistent: true });
  } catch (error) {
    logRequestError("web_projects.load", error, res.locals.requestId);
    return res.status(503).json({ error: "Не удалось загрузить проекты" });
  }
});
app.put("/api/projects", conversationWriteLimiter, express.json({ limit: "64kb" }), async (req, res) => {
  if (!database || !await databaseReady) return res.status(503).json({ error: "Для синхронизации проектов требуется PostgreSQL" });
  const parsed = z.object({ projects: z.array(projectSchema).max(100) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Некорректный список проектов" });
  const ownerKey = webOwnerKey(req, res);
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const ids = parsed.data.projects.map((project) => project.id);
    await client.query("DELETE FROM deepai_projects WHERE owner_key = $1 AND NOT (project_id = ANY($2::uuid[]))", [ownerKey, ids]);
    for (const project of parsed.data.projects) {
      await client.query(
        `INSERT INTO deepai_projects (owner_key, project_id, name, created_at) VALUES ($1, $2, $3, to_timestamp($4 / 1000.0))
         ON CONFLICT (owner_key, project_id) DO UPDATE SET name = EXCLUDED.name`,
        [ownerKey, project.id, project.name, project.createdAt]
      );
    }
    await client.query("COMMIT");
    return res.json({ ok: true, persistent: true });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    logRequestError("web_projects.save", error, res.locals.requestId);
    return res.status(503).json({ error: "Не удалось сохранить проекты" });
  } finally { client.release(); }
});
app.get("/api/conversations", async (req, res) => {
  const prefix = `${webOwnerKey(req, res)}:`;
  if (database && await databaseReady) {
    try {
      const result = await database.query(
        "SELECT conversation_id, title, project_id, messages, updated_at FROM deepai_conversations WHERE channel = $1 AND conversation_id LIKE $2 ORDER BY updated_at DESC LIMIT 30",
        ["web", `${prefix}%`]
      );
      return res.json({ conversations: result.rows.map((row) => ({
        id: String(row.conversation_id).slice(prefix.length),
        title: typeof row.title === "string" ? row.title : undefined,
        projectId: typeof row.project_id === "string" ? row.project_id : null,
        messages: z.array(messageSchema).safeParse(row.messages).success ? row.messages : [],
        updatedAt: new Date(row.updated_at).getTime()
      })) });
    } catch (error) {
      logRequestError("web_history.load", error, res.locals.requestId);
    }
  }
  const conversations = [...webHistory.entries()]
    .filter(([key]) => key.startsWith(prefix))
    .slice(-30)
    .map(([key, messages]) => ({ id: key.slice(prefix.length), messages }));
  res.json({ conversations });
});
app.put("/api/conversations/:id", conversationWriteLimiter, express.json({ limit: "48mb" }), async (req, res) => {
  const id = conversationIdSchema.safeParse(req.params.id);
  const parsed = z.object({ title: z.string().trim().min(1).max(80).optional(), projectId: z.string().uuid().nullable().optional(), messages: conversationMessagesSchema }).safeParse(req.body);
  if (!id.success || !parsed.success) return res.status(400).json({ error: "Некорректный диалог" });
  const key = webConversationKey(req, id.data, res);
  if (database && await databaseReady) {
    try {
      await database.query(
        `INSERT INTO deepai_conversations (channel, conversation_id, title, project_id, messages, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, NOW())
         ON CONFLICT (channel, conversation_id)
         DO UPDATE SET title = COALESCE(EXCLUDED.title, deepai_conversations.title), project_id = EXCLUDED.project_id, messages = EXCLUDED.messages, updated_at = NOW()`,
        ["web", key, parsed.data.title ?? null, parsed.data.projectId ?? null, JSON.stringify(parsed.data.messages)]
      );
      await database.query(
        `DELETE FROM deepai_conversations
         WHERE channel = $1 AND conversation_id IN (
           SELECT conversation_id FROM deepai_conversations
           WHERE channel = $1 AND conversation_id LIKE $2
           ORDER BY updated_at DESC, conversation_id DESC OFFSET 30
         )`,
        ["web", `${webOwnerKey(req, res)}:%`]
      );
    } catch (error) {
      logRequestError("web_history.save", error, res.locals.requestId);
      return res.status(503).json({ error: "Не удалось сохранить диалог в базе данных" });
    }
  } else if (!cacheWebHistory(key, parsed.data.messages)) {
    return res.status(413).json({ error: "Диалог слишком велик для временного хранилища сервера" });
  }
  res.json({ ok: true, persistent: Boolean(database && await databaseReady) });
});
app.delete("/api/conversations/:id", async (req, res) => {
  const id = conversationIdSchema.safeParse(req.params.id);
  if (!id.success) return res.status(400).json({ error: "Некорректный идентификатор диалога" });
  const key = webConversationKey(req, id.data, res);
  deleteCachedWebHistory(key);
  if (database && await databaseReady) {
    try {
      await database.query("DELETE FROM deepai_conversations WHERE channel = $1 AND conversation_id = $2", ["web", key]);
    } catch (error) {
      logRequestError("web_history.delete", error, res.locals.requestId);
      return res.status(503).json({ error: "Не удалось удалить диалог из базы данных" });
    }
  }
  res.json({ ok: true });
});

const telegramHistory = new BoundedCache<Array<{ role: "user" | "assistant"; content: string; images?: string[]; files?: Array<{ filename: string; data: string }>; audio?: { data: string; sampleRate?: number }; video?: { filename: string; data: string } }>>(2000, 16 * 1024 * 1024);
type TelegramQuota = { day: string; daily: number; minuteStartedAt: number; minute: number; active: number; inputTokens: number; outputTokens: number; reservedInputTokens: number; reservedOutputTokens: number };
const telegramQuotas = new Map<string, TelegramQuota>();
let telegramActiveGenerations = 0;
function getTelegramQuota(key: string) {
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  let quota = telegramQuotas.get(key);
  if (!quota) {
    quota = { day, daily: 0, minuteStartedAt: now, minute: 0, active: 0, inputTokens: 0, outputTokens: 0, reservedInputTokens: 0, reservedOutputTokens: 0 };
    telegramQuotas.set(key, quota);
  }
  if (quota.day !== day) {
    quota = resetDailyTokenUsage({ ...quota, daily: 0, minuteStartedAt: now, minute: 0 }, day);
    telegramQuotas.set(key, quota);
  }
  if (now - quota.minuteStartedAt >= 60_000) { quota.minuteStartedAt = now; quota.minute = 0; }
  telegramQuotas.delete(key);
  telegramQuotas.set(key, quota);
  if (telegramQuotas.size > 5_000) {
    const oldestInactive = [...telegramQuotas.entries()].find(([, candidate]) => candidate.active === 0);
    if (oldestInactive) telegramQuotas.delete(oldestInactive[0]);
  }
  return quota;
}
const databaseReady = database
  ? database.query(`
      CREATE TABLE IF NOT EXISTS deepai_conversations (
        channel TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        messages JSONB NOT NULL DEFAULT '[]'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (channel, conversation_id)
      )
    `).then(async () => {
      await database!.query("ALTER TABLE deepai_conversations ADD COLUMN IF NOT EXISTS title TEXT");
      await database!.query("ALTER TABLE deepai_conversations ADD COLUMN IF NOT EXISTS project_id UUID");
      await database!.query("CREATE INDEX IF NOT EXISTS deepai_conversations_updated_at_idx ON deepai_conversations (updated_at)");
      await database!.query("CREATE TABLE IF NOT EXISTS deepai_users (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, session_version INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
      await database!.query("ALTER TABLE deepai_users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0");
      await database!.query("CREATE INDEX IF NOT EXISTS deepai_users_created_at_idx ON deepai_users (created_at DESC)");
      await database!.query("CREATE TABLE IF NOT EXISTS deepai_projects (owner_key TEXT NOT NULL, project_id UUID NOT NULL, name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (owner_key, project_id))");
      await database!.query("CREATE INDEX IF NOT EXISTS deepai_projects_owner_created_idx ON deepai_projects (owner_key, created_at DESC)");
      await database!.query("CREATE TABLE IF NOT EXISTS deepai_preferences (owner_key TEXT PRIMARY KEY, theme TEXT NOT NULL DEFAULT 'dark' CHECK (theme IN ('dark', 'light')), model_id TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
      await database!.query("ALTER TABLE deepai_preferences ADD COLUMN IF NOT EXISTS model_id TEXT");
      return true;
    }).catch((error) => {
      logRequestError("database.initialize", error, "system");
      return false;
    })
  : Promise.resolve(false);

let persistenceWritesSinceCleanup = 0;
async function cleanupExpiredConversations() {
  if (!database || !await databaseReady) return;
  persistenceWritesSinceCleanup += 1;
  if (persistenceWritesSinceCleanup < 100) return;
  persistenceWritesSinceCleanup = 0;
  try {
    await database.query(
      "DELETE FROM deepai_conversations WHERE updated_at < NOW() - ($1::int * INTERVAL '1 day')",
      [conversationRetentionDays]
    );
  } catch (error) {
    logRequestError("database.retention_cleanup", error, "system", "warn");
  }
}

async function loadTelegramHistory(key: string) {
  if (database && await databaseReady) {
    try {
      const result = await database.query(
        "SELECT messages FROM deepai_conversations WHERE channel = $1 AND conversation_id = $2",
        ["telegram", key]
      );
      const parsed = z.array(messageSchema).safeParse(result.rows[0]?.messages ?? []);
      return parsed.success ? parsed.data : [];
    } catch (error) {
      logRequestError("telegram_history.load", error, "system");
    }
  }
  return telegramHistory.get(key) ?? [];
}

async function saveTelegramHistory(key: string, messages: Array<{ role: "user" | "assistant"; content: string; images?: string[]; files?: Array<{ filename: string; data: string }>; audio?: { data: string; sampleRate?: number }; video?: { filename: string; data: string } }>) {
  telegramHistory.set(key, messages);
  if (database && await databaseReady) {
    try {
      await database.query(
        `INSERT INTO deepai_conversations (channel, conversation_id, messages, updated_at)
         VALUES ($1, $2, $3::jsonb, NOW())
         ON CONFLICT (channel, conversation_id)
         DO UPDATE SET messages = EXCLUDED.messages, updated_at = NOW()`,
        ["telegram", key, JSON.stringify(messages)]
      );
      await cleanupExpiredConversations();
    } catch (error) {
      logRequestError("telegram_history.save", error, "system");
    }
  }
}

async function clearTelegramHistory(key: string): Promise<boolean> {
  telegramHistory.delete(key);
  if (database && await databaseReady) {
    try {
      await database.query(
        "DELETE FROM deepai_conversations WHERE channel = $1 AND conversation_id = $2",
        ["telegram", key]
      );
    } catch (error) {
      logRequestError("telegram_history.clear", error, "system");
      return false;
    }
  }
  return true;
}

app.get("/api/usage", requireAccess, (req, res) => {
  const record = getUsage(req);
  res.json({
    dateUtc: record.day,
    requests: record.requests,
    inputTokens: record.inputTokens,
    outputTokens: record.outputTokens,
    reservedInputTokens: record.reservedInputTokens,
    reservedOutputTokens: record.reservedOutputTokens,
    remainingDailyInputTokens: Math.max(0, limits.dailyInputTokens - record.inputTokens - record.reservedInputTokens),
    remainingDailyOutputTokens: Math.max(0, limits.dailyOutputTokens - record.outputTokens - record.reservedOutputTokens),
    activeGenerations: webConcurrency.getActive(currentUsageKey(req)),
    limits
  });
});

app.get("/api/health", async (_req, res) => {
  res.json({
    ok: true,
    service: "deepai-api",
    model,
    limits: { ...limits, window: "1 minute / UTC day", scope: "web per IP; Telegram per bot instance; in-memory counters" },
    openaiConfigured: Boolean(openai),
    openaiRequest: { timeoutMs: openaiTimeoutMs, maxRetries: openaiMaxRetries },
    telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    persistentStorage: await databaseReady
  });
});

const diagnosticsLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 5, standardHeaders: "draft-8", legacyHeaders: false });
app.get("/api/diagnostics/model", requireAccess, diagnosticsLimiter, async (_req, res) => {
  if (!openai) {
    return res.status(503).json({
      ready: false,
      stage: "configuration",
      model,
      error: "OPENAI_API_KEY is not configured"
    });
  }
  try {
    const modelInfo = await openai.models.retrieve(model);
    return res.json({
      ready: true,
      stage: "model-access",
      model: modelInfo.id,
      reasoningEffort,
      inferenceTested: false,
      note: "Model access was checked without generating a response or consuming output tokens."
    });
  } catch (error) {
    const status = typeof error === "object" && error !== null && "status" in error
      ? Number((error as { status?: unknown }).status)
      : 0;
    return res.status(502).json({
      ready: false,
      stage: "model-access",
      model,
      error: status === 401 ? "The API key is invalid or unauthorized."
        : status === 404 ? "The configured model is not available to this API project."
          : "The model access check failed. Verify the API key, project permissions, and network."
    });
  }
});

const inferenceDiagnosticsLimiter = rateLimit({ windowMs: 5 * 60_000, limit: 1, standardHeaders: "draft-8", legacyHeaders: false });
app.post("/api/diagnostics/inference", requireAccess, inferenceDiagnosticsLimiter, trackRequestUsage, limitConcurrentGenerations, async (req, res) => {
  if (!openai) {
    return res.status(503).json({ ready: false, inferenceTested: false, error: "OPENAI_API_KEY is not configured" });
  }
  const diagnosticMessages = [{ role: "user" as const, content: "Reply with exactly: OK" }];
  const estimatedInput = estimateInputTokens(diagnosticMessages, getAssistantInstructions(process.env.DEEPAI_SYSTEM_PROMPT));
  const usage = getUsage(req);
  const reservation = reserveDailyTokenBudget(usage, {
    estimatedInput,
    dailyInputLimit: limits.dailyInputTokens,
    dailyOutputLimit: limits.dailyOutputTokens,
    requestOutputLimit: 64
  });
  if (!reservation) return res.status(429).json({ ready: false, inferenceTested: false, error: "Daily token budget is exhausted" });
  try {
    const response = await openai.responses.create({
      model,
      reasoning: { effort: "low" },
      instructions: getAssistantInstructions(process.env.DEEPAI_SYSTEM_PROMPT),
      input: diagnosticMessages,
      tools: [],
      max_output_tokens: reservation.outputTokens
    });
    trackModelUsage(req, response.usage?.input_tokens, response.usage?.output_tokens, estimatedInput, reservation.outputTokens);
    return res.json({
      ready: response.status === "completed" && Boolean(response.output_text?.trim()),
      inferenceTested: true,
      model,
      reply: response.output_text?.trim() ?? "",
      usage: response.usage
    });
  } catch (error) {
    logRequestError("diagnostics.inference", error, res.locals.requestId);
    return res.status(502).json({ ready: false, inferenceTested: false, requestId: res.locals.requestId, error: "The model inference test failed. Check API key, project access, and model availability." });
  } finally {
    reservation.release();
  }
});

app.get("/api/capabilities", requireAccess, (_req, res) => {
  res.json({
    model,
    models: modelRegistry.models.map(({ id, label }) => ({ id, label, active: id === model })),
    reasoningEffort,
    streaming: true,
    context: { maxEstimatedInputTokens: limits.inputTokens, automaticallyDropsOldestMessages: true },
    attachments: {
      maxTotalDecodedBytesPerRequest: 32 * 1024 * 1024,
      images: { enabled: true, mimeTypes: ["image/png", "image/jpeg", "image/webp"], maxPerMessage: 4, maxBytesEach: 4 * 1024 * 1024 },
      files: { enabled: true, mimeTypes: ["application/pdf", "text/plain", "text/markdown", "text/csv", "application/json"], extensions: ["pdf", "txt", "md", "csv", "json"], maxPerMessage: 2, maxBytesEach: 4 * 1024 * 1024 },
      audio: { enabled: true, mimeTypes: ["audio/mpeg", "audio/mp4", "audio/wav", "audio/webm", "audio/ogg", "audio/pcm"], maxPerMessage: 1, maxBytesEach: 16 * 1024 * 1024 },
      video: { enabled: process.env.DEEPAI_ENABLE_VIDEO_UNDERSTANDING === "true", mimeTypes: ["video/mp4"], maxPerRequest: 1, maxBytesEach: 12 * 1024 * 1024 }
    },
    tools: {
      webSearch: process.env.DEEPAI_ENABLE_WEB_SEARCH === "true",
      codeInterpreter: process.env.DEEPAI_ENABLE_CODE_INTERPRETER === "true",
      videoUnderstanding: process.env.DEEPAI_ENABLE_VIDEO_UNDERSTANDING === "true"
    },
    limits,
    provider: { timeoutMs: openaiTimeoutMs, maxRetries: openaiMaxRetries }
  });
});

type AssistantRequestMessage = ChatMessage;

async function prepareResponsesInput(messages: AssistantRequestMessage[], signal?: AbortSignal) {
  if (!openai) throw new Error("OPENAI_API_KEY is not configured on the server");
  const videoFileIds: Array<string | undefined> = new Array(messages.length);
  const uploadedIds: string[] = [];
  const cleanup = async () => {
    await Promise.all(uploadedIds.map(async (id) => {
      try {
        await openai.files.delete(id);
      } catch (error) {
        logRequestError("video_file.cleanup", error, "system", "warn");
      }
    }));
  };
  try {
    for (let index = 0; index < messages.length; index += 1) {
      const video = messages[index].video;
      if (!video) continue;
      if (process.env.DEEPAI_ENABLE_VIDEO_UNDERSTANDING !== "true") {
        throw new Error("Video understanding is disabled");
      }
      const base64 = video.data.slice(video.data.indexOf(",") + 1);
      const uploaded = await openai.files.create({
        file: await toFile(Buffer.from(base64, "base64"), video.filename, { type: "video/mp4" }),
        purpose: "user_data"
      }, { signal });
      videoFileIds[index] = uploaded.id;
      uploadedIds.push(uploaded.id);
    }
    return { input: toResponsesInput(messages, videoFileIds), cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function generateReply(messages: Array<{ role: "user" | "assistant"; content: string; images?: string[]; files?: Array<{ filename: string; data: string }>; audio?: { data: string; sampleRate?: number }; video?: { filename: string; data: string } }>, maxOutputTokens = limits.outputTokens, signal?: AbortSignal, selectedModel = model) {
  if (!inputWithinLimit(messages)) throw new Error(`Input exceeds the configured limit of ${limits.inputTokens} estimated tokens`);
  if (!openai) throw new Error("OPENAI_API_KEY is not configured on the server");
  const prepared = await prepareResponsesInput(messages, signal);
  try {
    const response = await openai.responses.create({
      model: selectedModel,
      reasoning: { effort: reasoningEffort },
      instructions: getAssistantInstructions(process.env.DEEPAI_SYSTEM_PROMPT),
      input: prepared.input,
      tools: getAssistantTools(),
      max_output_tokens: maxOutputTokens
    }, { signal });
    if (response.status === "failed" || response.status === "cancelled") {
      throw new Error("The model response did not complete successfully");
    }
    return {
      text: response.output_text?.trim() || "Не удалось получить текстовый ответ. Попробуйте ещё раз.",
      usage: response.usage,
      incomplete: response.status === "incomplete",
      incompleteReason: response.incomplete_details?.reason
    };
  } finally {
    await prepared.cleanup();
  }
}

app.post("/api/chat", chatRateLimiter, trackRequestUsage, limitConcurrentGenerations, express.json({ limit: "48mb" }), async (req, res) => {
  const parsed = chatSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Некорректный формат сообщений" });
  let selectedModel: string;
  try { selectedModel = resolveRequestedModel(modelRegistry, parsed.data.model).id; }
  catch { return res.status(400).json({ error: "Выбранная модель не включена в конфигурацию сервера" }); }
  if (parsed.data.messages.some((message) => message.video) && process.env.DEEPAI_ENABLE_VIDEO_UNDERSTANDING !== "true") return res.status(403).json({ error: "Анализ видео отключён на сервере" });
  const fittedContext = fitConversationToInputBudget(parsed.data.messages, limits.inputTokens, getAssistantInstructions(process.env.DEEPAI_SYSTEM_PROMPT));
  if (!fittedContext) return res.status(413).json({ error: `Последнее сообщение превышает лимит контекста в ${limits.inputTokens.toLocaleString("ru-RU")} оценённых токенов.` });
  const requestMessages = fittedContext.messages;
  const usage = getUsage(req);
  const estimatedInput = estimateInputTokens(requestMessages, getAssistantInstructions(process.env.DEEPAI_SYSTEM_PROMPT));
  const reservation = reserveDailyTokenBudget(usage, {
    estimatedInput,
    dailyInputLimit: limits.dailyInputTokens,
    dailyOutputLimit: limits.dailyOutputTokens,
    requestOutputLimit: limits.outputTokens
  });
  if (!reservation) return res.status(429).json({ error: "Достигнут дневной лимит токенов. Попробуйте завтра." });
  const abortController = new AbortController();
  res.once("close", () => {
    if (!res.writableEnded) abortController.abort();
  });
  try {
    const result = await generateReply(requestMessages, reservation.outputTokens, abortController.signal, selectedModel);
    trackModelUsage(req, result.usage?.input_tokens, result.usage?.output_tokens, estimatedInput, reservation.outputTokens);
    res.json({ reply: result.text, model: selectedModel, incomplete: result.incomplete, incompleteReason: result.incompleteReason, contextTruncated: fittedContext.droppedMessages > 0, droppedMessages: fittedContext.droppedMessages });
  } catch (error) {
    logRequestError("chat.request", error, res.locals.requestId);
    const message = error instanceof Error ? error.message : "Unknown server error";
    res.status(503).json({ requestId: res.locals.requestId, error: message.includes("OPENAI_API_KEY") ? message : "Сервис ИИ временно недоступен" });
  } finally {
    reservation.release();
  }
});

app.post("/api/chat/stream", chatRateLimiter, trackRequestUsage, limitConcurrentGenerations, express.json({ limit: "48mb" }), async (req, res) => {
  const parsed = chatSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Некорректный формат сообщений" });
  let selectedModel: string;
  try { selectedModel = resolveRequestedModel(modelRegistry, parsed.data.model).id; }
  catch { return res.status(400).json({ error: "Выбранная модель не включена в конфигурацию сервера" }); }
  if (parsed.data.messages.some((message) => message.video) && process.env.DEEPAI_ENABLE_VIDEO_UNDERSTANDING !== "true") return res.status(403).json({ error: "Анализ видео отключён на сервере" });
  const fittedContext = fitConversationToInputBudget(parsed.data.messages, limits.inputTokens, getAssistantInstructions(process.env.DEEPAI_SYSTEM_PROMPT));
  if (!fittedContext) return res.status(413).json({ error: `Последнее сообщение превышает лимит контекста в ${limits.inputTokens.toLocaleString("ru-RU")} оценённых токенов.` });
  const requestMessages = fittedContext.messages;
  const usage = getUsage(req);
  const estimatedInput = estimateInputTokens(requestMessages, getAssistantInstructions(process.env.DEEPAI_SYSTEM_PROMPT));
  if (!openai) return res.status(503).json({ error: "OPENAI_API_KEY is not configured on the server" });
  const reservation = reserveDailyTokenBudget(usage, {
    estimatedInput,
    dailyInputLimit: limits.dailyInputTokens,
    dailyOutputLimit: limits.dailyOutputTokens,
    requestOutputLimit: limits.outputTokens
  });
  if (!reservation) return res.status(429).json({ error: "Достигнут дневной лимит токенов. Попробуйте завтра." });
  const abortController = new AbortController();
  res.on("close", () => abortController.abort());
  let prepared: Awaited<ReturnType<typeof prepareResponsesInput>>;
  try {
    prepared = await prepareResponsesInput(requestMessages, abortController.signal);
  } catch (error) {
    reservation.release();
    logRequestError("chat.prepare_attachments", error, res.locals.requestId);
    return res.status(503).json({ error: "Не удалось подготовить вложение для анализа" });
  }

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
  const heartbeat = setInterval(() => {
    if (!res.destroyed) res.write(": keep-alive\n\n");
  }, 15_000);
  heartbeat.unref();
  if (fittedContext.droppedMessages > 0) {
    res.write(`data: ${JSON.stringify({ contextTruncated: true, droppedMessages: fittedContext.droppedMessages })}\n\n`);
  }

  try {
    const stream = await openai.responses.create({
      model: selectedModel,
      reasoning: { effort: reasoningEffort },
      instructions: getAssistantInstructions(process.env.DEEPAI_SYSTEM_PROMPT),
      input: prepared.input,
      tools: getAssistantTools(),
      max_output_tokens: reservation.outputTokens,
      stream: true
    }, { signal: abortController.signal });
    for await (const event of stream) {
      if (res.destroyed) break;
      if (event.type === "response.output_text.delta") {
        res.write(`data: ${JSON.stringify({ delta: event.delta })}\n\n`);
      } else if (event.type === "response.completed") {
        trackModelUsage(req, event.response.usage?.input_tokens, event.response.usage?.output_tokens, estimatedInput, reservation.outputTokens);
        res.write(`data: ${JSON.stringify({ done: true, model: selectedModel })}\n\n`);
      } else if (event.type === "response.incomplete") {
        trackModelUsage(req, event.response.usage?.input_tokens, event.response.usage?.output_tokens, estimatedInput, reservation.outputTokens);
        res.write(`data: ${JSON.stringify({ error: event.response.incomplete_details?.reason === "max_output_tokens" ? "Ответ достиг лимита выходных токенов. Увеличьте MAX_OUTPUT_TOKENS или сократите запрос." : "Модель завершила ответ не полностью." })}\n\n`);
      } else if (event.type === "response.failed") {
        trackModelUsage(req, event.response.usage?.input_tokens, event.response.usage?.output_tokens, estimatedInput, reservation.outputTokens);
        res.write(`data: ${JSON.stringify({ error: "Модель не смогла завершить ответ" })}\n\n`);
      }
    }
    if (!res.destroyed) res.end();
  } catch (error) {
    logRequestError("chat.stream", error, res.locals.requestId);
    if (!res.destroyed) {
      res.write(`data: ${JSON.stringify({ error: "Сервис ИИ временно недоступен" })}\n\n`);
      res.end();
    }
  } finally {
    clearInterval(heartbeat);
    await prepared.cleanup();
    reservation.release();
  }
});

const telegramToken = process.env.TELEGRAM_BOT_TOKEN;
const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
if (telegramToken) {
  const bot = new Bot(telegramToken);
  bot.on("message:text", async (ctx) => {
    const text = ctx.message.text.trim();
    const historyKey = String(ctx.chat.id) + ":" + String(ctx.from?.id ?? ctx.chat.id);
    if (text.startsWith("/help")) {
      await ctx.reply("Я умею отвечать на вопросы и помогать с задачами. Команда /usage показывает лимиты и расход, /reset очищает контекст диалога.");
      return;
    }
    if (text.startsWith("/usage")) {
      const quota = getTelegramQuota(historyKey);
      const remainingInput = Math.max(0, limits.dailyInputTokens - quota.inputTokens - quota.reservedInputTokens);
      const remainingOutput = Math.max(0, limits.dailyOutputTokens - quota.outputTokens - quota.reservedOutputTokens);
      await ctx.reply([
        "Использование DeepAi за текущие UTC-сутки:",
        `Запросы: ${quota.daily}/${limits.perDay}`,
        `Запросы за минуту: ${quota.minute}/${limits.perMinute}`,
        `Входные токены: ${quota.inputTokens.toLocaleString("ru-RU")} (осталось примерно ${remainingInput.toLocaleString("ru-RU")})`,
        `Выходные токены: ${quota.outputTokens.toLocaleString("ru-RU")} (осталось ${remainingOutput.toLocaleString("ru-RU")})`,
        `Одновременные генерации в диалоге: ${quota.active}/${limits.concurrent}`
      ].join("\n"));
      return;
    }
    if (text.startsWith("/reset")) {
      const cleared = await clearTelegramHistory(historyKey);
      await ctx.reply(cleared
        ? "История диалога очищена. Начнём заново!"
        : "Не удалось удалить сохранённую историю. Попробуй ещё раз позже.");
      return;
    }
    if (!text || text.startsWith("/start")) {
      await ctx.reply("Привет! Я DeepAi на базе GPT-6.3 Astra. Напиши свой вопрос.");
      return;
    }
    const quota = getTelegramQuota(historyKey);
    if (quota.minute >= limits.perMinute || quota.daily >= limits.perDay) {
      await ctx.reply(quota.daily >= limits.perDay ? `Достигнут дневной лимит ${limits.perDay} запросов. Попробуйте завтра.` : `Достигнут лимит ${limits.perMinute} запросов в минуту. Подождите немного.`);
      return;
    }
    if (quota.active >= limits.concurrent) {
      await ctx.reply(`Уже выполняются ${limits.concurrent} генерации в этом диалоге. Дождитесь завершения ответа.`);
      return;
    }
    if (telegramActiveGenerations >= limits.telegramConcurrent) {
      await ctx.reply("Сейчас сервер обрабатывает максимальное число запросов Telegram. Попробуйте немного позже.");
      return;
    }
    quota.minute += 1;
    quota.daily += 1;
    quota.active += 1;
    telegramActiveGenerations += 1;
    try {
      await ctx.replyWithChatAction("typing");
      const history = await loadTelegramHistory(historyKey);
      history.push({ role: "user", content: text });
      const recentMessages = history.slice(-20);
      const fittedContext = fitConversationToInputBudget(recentMessages, limits.inputTokens, getAssistantInstructions(process.env.DEEPAI_SYSTEM_PROMPT));
      if (!fittedContext) {
        await ctx.reply("Последнее сообщение превышает лимит контекста. Отправь более короткий запрос.");
        return;
      }
      const requestMessages = fittedContext.messages;
      const estimatedInput = estimateInputTokens(requestMessages, getAssistantInstructions(process.env.DEEPAI_SYSTEM_PROMPT));
      if (fittedContext.droppedMessages > 0) {
        await ctx.reply("Для продолжения я сократил старую часть истории диалога, сохранив последние сообщения.");
      }
      const reservation = reserveDailyTokenBudget(quota, {
        estimatedInput,
        dailyInputLimit: limits.dailyInputTokens,
        dailyOutputLimit: limits.dailyOutputTokens,
        requestOutputLimit: limits.outputTokens
      });
      if (!reservation) {
        await ctx.reply("Достигнут дневной лимит токенов. Попробуйте завтра.");
        return;
      }
      try {
        const result = await generateReply(requestMessages, reservation.outputTokens);
        quota.inputTokens += result.usage?.input_tokens ?? estimatedInput;
        quota.outputTokens += result.usage?.output_tokens ?? reservation.outputTokens;
        const reply = result.incomplete
          ? `${result.text}\n\n[Ответ мог быть неполным из-за ограничения длины.]`
          : result.text;
        history.push({ role: "assistant", content: reply });
        await saveTelegramHistory(historyKey, history.slice(-20));
        for (let offset = 0; offset < reply.length; offset += 4000) {
          await ctx.reply(reply.slice(offset, offset + 4000));
        }
      } finally {
        reservation.release();
      }
    } catch (error) {
      logRequestError("telegram.request", error, "system");
      await ctx.reply("Сейчас не удалось получить ответ. Попробуй немного позже.");
    } finally {
      const currentQuota = telegramQuotas.get(historyKey);
      if (currentQuota) currentQuota.active = Math.max(0, currentQuota.active - 1);
      telegramActiveGenerations = Math.max(0, telegramActiveGenerations - 1);
    }
  });

  app.post("/api/telegram/webhook",
    (req, res, next) => {
      if (!webhookSecret || req.header("x-telegram-bot-api-secret-token") !== webhookSecret) {
        return res.sendStatus(401);
      }
      next();
    },
    express.json({ limit: "1mb" }),
    async (req, res) => {
    try {
      await bot.handleUpdate(req.body);
      res.sendStatus(200);
    } catch (error) {
      logRequestError("telegram.webhook", error, res.locals.requestId);
      res.sendStatus(500);
    }
  });
}

app.use("/api", (_req, res) => {
  res.status(404).json({ requestId: res.locals.requestId, error: "API endpoint not found" });
});

const currentDir = dirname(fileURLToPath(import.meta.url));
const webDist = resolve(currentDir, "../../web/dist");
if (existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get("/{*splat}", (_req, res) => res.sendFile(resolve(webDist, "index.html")));
}

app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(error);
  const reportedStatus = typeof error === "object" && error !== null && "status" in error
    ? Number((error as { status?: unknown }).status)
    : 500;
  const status = reportedStatus === 400 || reportedStatus === 413 ? reportedStatus : 500;
  logRequestError("http.unhandled", error, res.locals.requestId);
  return res.status(status).json({
    requestId: res.locals.requestId,
    error: status === 413 ? "Размер тела запроса превышает допустимый лимит"
      : status === 400 ? "Некорректное тело запроса"
        : "Внутренняя ошибка сервера"
  });
});

const server = app.listen(port, "0.0.0.0", () => {
  console.log(`DeepAi server listening on port ${port}; model=${model}`);
});

let shutdownStarted = false;
async function shutdown(signal: string) {
  if (shutdownStarted) return;
  shutdownStarted = true;
  console.log(`DeepAi received ${signal}; starting graceful shutdown`);
  const forceExit = setTimeout(() => {
    console.error("Graceful shutdown timed out; forcing process exit");
    process.exit(1);
  }, 10_000);
  forceExit.unref();
  server.close(async (error) => {
    try {
      if (database) await database.end();
      clearTimeout(forceExit);
      if (error) {
        logRequestError("server.http_shutdown", error, "system");
        process.exit(1);
      }
      console.log("DeepAi shutdown completed");
      process.exit(0);
    } catch (shutdownError) {
      logRequestError("server.resource_cleanup", shutdownError, "system");
      process.exit(1);
    }
  });
  server.closeIdleConnections();
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
