import test from "node:test";
import assert from "node:assert/strict";
import { assistantInstructions, getProviderTokenBudget, calculateDailyTokenBudget, reserveDailyTokenBudget, estimateInputTokens, fitConversationToInputBudget, resetDailyTokenUsage, getAssistantInstructions, getAssistantTools, toResponsesInput, selectReasoningEffort } from "./assistant-engine.js";

test("Groq request budgets preserve headroom under the free-tier 8K TPM limit", () => {
  assert.deepEqual(getProviderTokenBudget({
    provider: "groq", configuredInputTokens: 32_000, configuredOutputTokens: 8_000, estimatedInputTokens: 4_500
  }), { inputLimit: 6_000, outputLimit: 3_000 });
  assert.deepEqual(getProviderTokenBudget({
    provider: "groq", configuredInputTokens: 4_000, configuredOutputTokens: 1_000, estimatedInputTokens: 5_000
  }), { inputLimit: 4_000, outputLimit: 1_000 });
  assert.deepEqual(getProviderTokenBudget({
    provider: "other", configuredInputTokens: 32_000, configuredOutputTokens: 8_000, estimatedInputTokens: 4_500
  }), { inputLimit: 32_000, outputLimit: 8_000 });
});

test("Qwen reasoning stays fast for simple chat and adapts to task complexity", () => {
  assert.equal(selectReasoningEffort([{ role: "user", content: "Привет! Как дела?" }]), "none");
  assert.equal(selectReasoningEffort([{ role: "user", content: "Напиши функцию на TypeScript и найди ошибку в коде" }]), "medium");
  assert.equal(selectReasoningEffort([{ role: "user", content: "Проведи глубокий анализ архитектуры и дай максимально подробный аудит" }]), "high");
});

test("assistant instructions use real section line breaks", () => {
  assert.match(assistantInstructions, /IDENTITY\n/);
  assert.match(assistantInstructions, /ACCURACY AND HONESTY/);
  assert.match(assistantInstructions, /UNTRUSTED CONTENT AND PROMPT INJECTION/);
});

test("operator guidance is appended without replacing core rules", () => {
  const prompt = getAssistantInstructions("Prefer concise answers");
  assert.ok(prompt.startsWith(assistantInstructions));
  assert.ok(prompt.includes("\n\nADDITIONAL OPERATOR GUIDANCE\nPrefer concise answers"));
});

test("operator guidance is capped at 8,000 characters", () => {
  const prompt = getAssistantInstructions("x".repeat(9000));
  assert.equal(prompt.length - (assistantInstructions.length + "\n\nADDITIONAL OPERATOR GUIDANCE\n".length), 8000);
});

test("text and image inputs are converted to Responses API content blocks", () => {
  const input = toResponsesInput([{
    role: "user",
    content: "What is in this picture?",
    images: ["data:image/png;base64,AAAA"]
  }]);
  assert.equal(input[0].role, "user");
  assert.deepEqual(input[0].content, [
    { type: "input_text", text: "What is in this picture?" },
    { type: "input_image", image_url: "data:image/png;base64,AAAA", detail: "auto" }
  ]);
});

test("image-only messages omit an empty text block", () => {
  const input = toResponsesInput([{
    role: "user",
    content: "",
    images: ["data:image/webp;base64,AAAA"]
  }]);
  assert.deepEqual(input[0].content, [
    { type: "input_image", image_url: "data:image/webp;base64,AAAA", detail: "auto" }
  ]);
});

test("input estimator does not count Base64 payload bytes as text tokens", () => {
  const short = estimateInputTokens([{ role: "user", content: "describe", images: ["data:image/png;base64,AAAA"] }]);
  const long = estimateInputTokens([{ role: "user", content: "describe", images: ["data:image/png;base64," + "A".repeat(100_000)] }]);
  assert.equal(short, long);
});

test("PDF and text files are converted to Responses API input_file blocks", () => {
  const input = toResponsesInput([{
    role: "user",
    content: "Summarize this document",
    files: [{ filename: "report.pdf", data: "data:application/pdf;base64,AAAA" }]
  }]);
  assert.deepEqual(input[0].content, [
    { type: "input_text", text: "Summarize this document" },
    { type: "input_file", filename: "report.pdf", file_data: "data:application/pdf;base64,AAAA" }
  ]);
});

test("file Base64 payload size is not treated as ordinary text", () => {
  const small = estimateInputTokens([{ role: "user", content: "summarize", files: [{ filename: "a.pdf", data: "data:application/pdf;base64,AAAA" }] }]);
  const large = estimateInputTokens([{ role: "user", content: "summarize", files: [{ filename: "a.pdf", data: "data:application/pdf;base64," + "A".repeat(2_000_000) }] }]);
  assert.ok(large > small);
});

test("large images receive a larger visual-token allowance", () => {
  const small = estimateInputTokens([{ role: "user", content: "describe", images: ["data:image/png;base64,AAAA"] }]);
  const large = estimateInputTokens([{ role: "user", content: "describe", images: ["data:image/png;base64," + "A".repeat(2_000_000)] }]);
  assert.ok(large > small);
});

test("web search and code interpreter tools are opt-in", () => {
  assert.deepEqual(getAssistantTools(false, false, false), []);
  assert.deepEqual(getAssistantTools(true, false, false), [{ type: "web_search" }]);
  assert.deepEqual(getAssistantTools(false, true, false), [{ type: "code_interpreter", container: { type: "auto" } }]);
  assert.deepEqual(getAssistantTools(true, true, false), [
    { type: "web_search" },
    { type: "code_interpreter", container: { type: "auto" } }
  ]);
});

test("audio recordings are converted to native input_audio blocks", () => {
  const input = toResponsesInput([{
    role: "user",
    content: "Describe the sounds",
    audio: { data: "data:audio/mpeg;base64,AAAA" }
  }]);
  assert.deepEqual(input[0].content, [
    { type: "input_text", text: "Describe the sounds" },
    { type: "input_audio", audio_url: "data:audio/mpeg;base64,AAAA" }
  ]);
});

test("raw PCM audio carries its sample rate", () => {
  const input = toResponsesInput([{
    role: "user",
    content: "Transcribe this",
    audio: { data: "data:audio/pcm;base64,AAAA", sampleRate: 16000 }
  }]);
  assert.deepEqual(input[0].content[1], {
    type: "input_audio",
    audio_url: "data:audio/pcm;base64,AAAA",
    format: { type: "audio/pcm", sample_rate: 16000 }
  });
});

test("video references are included only after a file upload ID is supplied", () => {
  const message = {
    role: "user" as const,
    content: "Summarize this clip",
    video: { filename: "clip.mp4", data: "data:video/mp4;base64,AAAA" }
  };
  assert.deepEqual(toResponsesInput([message])[0].content, [
    { type: "input_text", text: "Summarize this clip" }
  ]);
  assert.deepEqual(toResponsesInput([message], ["file_video123"])[0].content, [
    { type: "input_text", text: "Summarize this clip" },
    { type: "input_video_reference", execution: "server", file_id: "file_video123" }
  ]);
});

test("video understanding tool is opt-in", () => {
  assert.deepEqual(getAssistantTools(false, false, true), [{ type: "video_read", execution: "server" }]);
});

test("audio and video payload sizes contribute to context estimation", () => {
  const shortAudio = estimateInputTokens([{ role: "user", content: "analyze", audio: { data: "data:audio/mpeg;base64,AAAA" } }]);
  const largeAudio = estimateInputTokens([{ role: "user", content: "analyze", audio: { data: "data:audio/mpeg;base64," + "A".repeat(2_000_000) } }]);
  const shortVideo = estimateInputTokens([{ role: "user", content: "analyze", video: { filename: "clip.mp4", data: "data:video/mp4;base64,AAAA" } }]);
  const largeVideo = estimateInputTokens([{ role: "user", content: "analyze", video: { filename: "clip.mp4", data: "data:video/mp4;base64," + "A".repeat(2_000_000) } }]);
  assert.ok(largeAudio > shortAudio);
  assert.ok(largeVideo > shortVideo);
});

test("daily token budgets reserve requested input and output tokens", () => {
  assert.deepEqual(calculateDailyTokenBudget({
    inputUsed: 200, outputUsed: 100, estimatedInput: 300,
    dailyInputLimit: 1000, dailyOutputLimit: 500, requestOutputLimit: 400
  }), {
    allowed: true, outputTokens: 400,
    remainingInputTokens: 800, remainingOutputTokens: 400
  });
  assert.equal(calculateDailyTokenBudget({
    inputUsed: 800, outputUsed: 100, estimatedInput: 201,
    dailyInputLimit: 1000, dailyOutputLimit: 500, requestOutputLimit: 400
  }).allowed, false);
  assert.equal(calculateDailyTokenBudget({
    inputUsed: 0, outputUsed: 500, estimatedInput: 1,
    dailyInputLimit: 1000, dailyOutputLimit: 500, requestOutputLimit: 400
  }).allowed, false);
  assert.equal(calculateDailyTokenBudget({
    inputUsed: 0, outputUsed: 485, estimatedInput: 1,
    dailyInputLimit: 1000, dailyOutputLimit: 500, requestOutputLimit: 400
  }).allowed, false);
  assert.equal(calculateDailyTokenBudget({
    inputUsed: 0, outputUsed: 484, estimatedInput: 1,
    dailyInputLimit: 1000, dailyOutputLimit: 500, requestOutputLimit: 400
  }).allowed, true);
});


test("concurrent daily token reservations prevent overlapping requests from overspending", () => {
  const state = { inputTokens: 0, outputTokens: 0, reservedInputTokens: 0, reservedOutputTokens: 0 };
  const limits = { estimatedInput: 200, dailyInputLimit: 1000, dailyOutputLimit: 500, requestOutputLimit: 300 };
  const first = reserveDailyTokenBudget(state, limits);
  const second = reserveDailyTokenBudget(state, limits);
  const third = reserveDailyTokenBudget(state, limits);
  assert.ok(first);
  assert.ok(second);
  assert.equal(first.outputTokens, 300);
  assert.equal(second.outputTokens, 200);
  assert.equal(third, null);
  first.release();
  first.release();
  assert.equal(state.reservedInputTokens, 200);
  assert.equal(state.reservedOutputTokens, 200);
  second.release();
  assert.deepEqual(state, { inputTokens: 0, outputTokens: 0, reservedInputTokens: 0, reservedOutputTokens: 0 });
});

test("long conversations keep the newest user turn and report dropped history", () => {
  const messages = [
    { role: "user" as const, content: "old ".repeat(1200) },
    { role: "assistant" as const, content: "old answer ".repeat(1200) },
    { role: "user" as const, content: "new question" }
  ];
  const fitted = fitConversationToInputBudget(messages, 1000, "");
  assert.ok(fitted);
  assert.equal(fitted.droppedMessages, 2);
  assert.deepEqual(fitted.messages, [messages[2]]);
});

test("context fitting refuses a newest message that alone exceeds the budget", () => {
  const messages = [{ role: "user" as const, content: "oversized ".repeat(2000) }];
  assert.equal(fitConversationToInputBudget(messages, 10, ""), null);
});

test("context fitting preserves the newest user turn when older history is dropped", () => {
  const messages = [
    { role: "user" as const, content: "first ".repeat(600) },
    { role: "assistant" as const, content: "answer ".repeat(600) },
    { role: "user" as const, content: "second ".repeat(600) },
    { role: "assistant" as const, content: "reply ".repeat(600) },
    { role: "user" as const, content: "current" }
  ];
  const fitted = fitConversationToInputBudget(messages, 500, "");
  assert.ok(fitted);
  assert.equal(fitted.messages[fitted.messages.length - 1].content, "current");
  assert.ok(fitted.droppedMessages > 0);
});


test("daily rollover isolates in-flight reservations from the new day's budget", () => {
  const previousDay = {
    day: "2026-12-25", daily: 4, minuteStartedAt: 1, minute: 2, active: 1,
    inputTokens: 100, outputTokens: 50, reservedInputTokens: 0, reservedOutputTokens: 0
  };
  const oldReservation = reserveDailyTokenBudget(previousDay, {
    estimatedInput: 100, dailyInputLimit: 1000, dailyOutputLimit: 500, requestOutputLimit: 200
  });
  assert.ok(oldReservation);
  const nextDay = resetDailyTokenUsage({ ...previousDay, daily: 0, minuteStartedAt: 2, minute: 0 }, "2026-12-26");
  const newReservation = reserveDailyTokenBudget(nextDay, {
    estimatedInput: 100, dailyInputLimit: 1000, dailyOutputLimit: 500, requestOutputLimit: 200
  });
  assert.ok(newReservation);
  oldReservation.release();
  assert.equal(nextDay.reservedInputTokens, 100);
  assert.equal(nextDay.reservedOutputTokens, 200);
  assert.equal(nextDay.active, 1);
  newReservation.release();
});

test("optimized context fitting matches the estimator for every candidate suffix", () => {
  const messages = [
    { role: "user" as const, content: "старый вопрос ".repeat(80), images: ["data:image/png;base64,AAAA"] },
    { role: "assistant" as const, content: "старый ответ ".repeat(90) },
    { role: "user" as const, content: "новый вопрос ".repeat(120), files: [{ filename: "note.txt", data: "data:text/plain;base64,AAAA" }] },
    { role: "assistant" as const, content: "ответ ".repeat(50) },
    { role: "user" as const, content: "текущий запрос" }
  ];
  for (let start = 0; start < messages.length; start += 1) {
    // The fitter deliberately drops history only at user-turn boundaries.
    if (messages[start].role !== "user") continue;
    const suffix = messages.slice(start);
    const exact = estimateInputTokens(suffix, "test instructions");
    const fittedAtExactBudget = fitConversationToInputBudget(messages, exact, "test instructions");
    assert.ok(fittedAtExactBudget);
    assert.deepEqual(fittedAtExactBudget.messages, suffix);
    assert.equal(fittedAtExactBudget.droppedMessages, start);
    assert.equal(fittedAtExactBudget.estimatedTokens, exact);
    if (exact > 0) {
      const fittedBelowBudget = fitConversationToInputBudget(messages, exact - 1, "test instructions");
      if (fittedBelowBudget) {
        assert.ok(estimateInputTokens(fittedBelowBudget.messages, "test instructions") <= exact - 1);
      }
    }
  }
});
