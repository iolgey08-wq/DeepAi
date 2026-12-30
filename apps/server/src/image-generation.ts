export const CLOUDFLARE_IMAGE_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const CLOUDFLARE_IMAGE_TIMEOUT_MS = 120_000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export class ImageProviderError extends Error {
  constructor(message: string, readonly statusCode: number, readonly retryAfterSeconds?: number) {
    super(message);
    this.name = "ImageProviderError";
  }
}

function getImageMimeType(bytes: Buffer) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

function readRetryAfter(response: Response) {
  const value = response.headers.get("retry-after");
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(86_400, Math.ceil(seconds));
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.min(86_400, Math.max(1, Math.ceil((date - Date.now()) / 1000))) : undefined;
}

export async function generateCloudflareImage(input: {
  accountId: string;
  apiToken: string;
  prompt: string;
  fetchImpl?: typeof fetch;
}) {
  const accountId = input.accountId.trim();
  const apiToken = input.apiToken.trim();
  if (!accountId || !apiToken) {
    throw new ImageProviderError("Генератор ещё не подключён: добавьте Cloudflare Account ID и API Token в переменные Render.", 503);
  }

  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${CLOUDFLARE_IMAGE_MODEL}`;
  let response: Response;
  try {
    response = await (input.fetchImpl ?? fetch)(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiToken}`, Accept: "application/json" },
      body: (() => {
        const form = new FormData();
        form.set("prompt", input.prompt);
        form.set("width", "1024");
        form.set("height", "1024");
        return form;
      })(),
      signal: AbortSignal.timeout(CLOUDFLARE_IMAGE_TIMEOUT_MS)
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new ImageProviderError(timedOut ? "Генерация заняла слишком много времени. Попробуйте ещё раз." : "Не удалось связаться с Cloudflare Workers AI.", 502);
  }

  const payload = await response.json().catch(() => null) as {
    success?: unknown;
    errors?: Array<{ message?: unknown }>;
    image?: unknown;
    result?: { image?: unknown } | unknown;
  } | null;

  if (!response.ok || payload?.success === false) {
    const providerMessage = payload?.errors?.map((item) => typeof item.message === "string" ? item.message : "").filter(Boolean).join("; ");
    const retryAfterSeconds = readRetryAfter(response);
    const statusCode = response.status === 429 ? 429 : 502;
    const message = response.status === 429
      ? "Cloudflare временно ограничил генерацию или закончилась бесплатная дневная квота. Попробуйте позже."
      : response.status === 401 || response.status === 403
        ? "Cloudflare отклонил доступ. Проверьте API Token и разрешение Workers AI: Run."
        : providerMessage || "Cloudflare не смог создать изображение. Попробуйте изменить описание.";
    throw new ImageProviderError(message, statusCode, retryAfterSeconds);
  }

  // Cloudflare's REST API wraps model output in { result: { image } }.
  // Some compatible responses expose the model output directly as { image }.
  const result = payload?.result && typeof payload.result === "object"
    ? (payload.result as { image?: unknown }).image
    : undefined;
  const encoded = result ?? payload?.image;
  if (typeof encoded !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
    throw new ImageProviderError("Cloudflare вернул изображение в неизвестном формате.", 502);
  }
  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES || bytes.toString("base64") !== encoded) {
    throw new ImageProviderError("Полученное изображение пустое или превышает допустимый размер 8 МБ.", 502);
  }
  const contentType = getImageMimeType(bytes);
  if (!contentType) throw new ImageProviderError("Cloudflare вернул неподдерживаемый формат изображения.", 502);
  return { bytes, contentType };
}


/**
 * FLUX.2 Klein follows detailed English prompts reliably. Translate only prompts
 * containing Cyrillic so ordinary English prompts do not spend chat-model quota.
 */
export async function prepareImagePrompt(
  prompt: string,
  translate: (source: string) => Promise<string>
): Promise<{ prompt: string; translated: boolean }> {
  const source = prompt.trim();
  if (!/[\u0400-\u04FF]/u.test(source)) return { prompt: source, translated: false };

  const translated = (await translate(source)).trim();
  if (!translated || translated.length > 4_000 || /[\u0400-\u04FF]/u.test(translated)) {
    throw new ImageProviderError("Не удалось корректно перевести описание. Попробуйте переформулировать запрос.", 502);
  }
  return { prompt: translated, translated: true };
}
