import test from "node:test";
import assert from "node:assert/strict";
import { generateCloudflareImage, ImageProviderError, CLOUDFLARE_IMAGE_MODEL, prepareImagePrompt } from "./image-generation.js";

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]).toString("base64");

function response(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

test("calls Cloudflare FLUX.2 Klein 4B and reads the documented REST result.image envelope", async () => {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  const result = await generateCloudflareImage({
    accountId: "account-123", apiToken: "secret-token", prompt: "A cinematic mountain landscape",
    fetchImpl: async (url, init) => {
      requestUrl = String(url);
      requestInit = init;
      return response(200, { success: true, result: { image: png } });
    }
  });
  assert.equal(requestUrl, `https://api.cloudflare.com/client/v4/accounts/account-123/ai/run/${CLOUDFLARE_IMAGE_MODEL}`);
  assert.equal(new Headers(requestInit?.headers).get("authorization"), "Bearer secret-token");
  assert.ok(requestInit?.body instanceof FormData);
  const form = requestInit?.body as FormData;
  assert.equal(form.get("prompt"), "A cinematic mountain landscape");
  assert.equal(form.get("width"), "1024");
  assert.equal(form.get("height"), "1024");
  assert.equal(new Headers(requestInit?.headers).get("content-type"), null);
  assert.equal(result.contentType, "image/png");
  assert.deepEqual(result.bytes, Buffer.from(png, "base64"));
});

test("also accepts a direct model image field", async () => {
  const result = await generateCloudflareImage({
    accountId: "account", apiToken: "token", prompt: "test",
    fetchImpl: async () => response(200, { image: png })
  });
  assert.equal(result.contentType, "image/png");
  assert.deepEqual(result.bytes, Buffer.from(png, "base64"));
});

test("rejects missing credentials without making a network request", async () => {
  await assert.rejects(
    () => generateCloudflareImage({ accountId: "", apiToken: "", prompt: "test", fetchImpl: async () => { throw new Error("must not call"); } }),
    (error: unknown) => error instanceof ImageProviderError && error.statusCode === 503
  );
});

test("preserves Cloudflare rate-limit retry information", async () => {
  await assert.rejects(
    () => generateCloudflareImage({
      accountId: "account", apiToken: "token", prompt: "test",
      fetchImpl: async () => response(429, { success: false, errors: [{ message: "rate limited" }] }, { "Retry-After": "75" })
    }),
    (error: unknown) => error instanceof ImageProviderError && error.statusCode === 429 && error.retryAfterSeconds === 75
  );
});

test("rejects invalid image payloads and non-image bytes", async () => {
  for (const encoded of ["not base64", Buffer.from("not an image").toString("base64")]) {
    await assert.rejects(() => generateCloudflareImage({
      accountId: "account", apiToken: "token", prompt: "test",
      fetchImpl: async () => response(200, { result: { image: encoded } })
    }), ImageProviderError);
  }
});

test("passes English prompts through without invoking translation", async () => {
  let called = false;
  const result = await prepareImagePrompt("  A quiet forest at sunrise  ", async () => {
    called = true;
    return "should not be used";
  });
  assert.deepEqual(result, { prompt: "A quiet forest at sunrise", translated: false });
  assert.equal(called, false);
});

test("translates Russian prompts before sending them to FLUX", async () => {
  let received = "";
  const result = await prepareImagePrompt("Кот в космическом шлеме на Луне", async (source) => {
    received = source;
    return "A cat wearing a space helmet on the Moon";
  });
  assert.equal(received, "Кот в космическом шлеме на Луне");
  assert.deepEqual(result, { prompt: "A cat wearing a space helmet on the Moon", translated: true });
});

test("rejects an empty or untranslated Cyrillic prompt", async () => {
  await assert.rejects(
    () => prepareImagePrompt("Нарисуй красивый город", async () => "красивый город"),
    (error: unknown) => error instanceof ImageProviderError && error.statusCode === 502
  );
});
