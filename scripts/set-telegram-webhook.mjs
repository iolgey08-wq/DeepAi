import "dotenv/config";

const token = process.env.TELEGRAM_BOT_TOKEN;
const baseUrl = process.env.APP_BASE_URL?.replace(/\/$/, "");
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;

if (!token || !baseUrl || !secret) {
  console.error("Set TELEGRAM_BOT_TOKEN, APP_BASE_URL, and TELEGRAM_WEBHOOK_SECRET before running this script.");
  process.exit(1);
}

const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    url: `${baseUrl}/api/telegram/webhook`,
    secret_token: secret,
    allowed_updates: ["message"]
  })
});
const result = await response.json();
if (!response.ok || !result.ok) {
  console.error("Telegram webhook setup failed:", result);
  process.exit(1);
}

const commandsResponse = await fetch(`https://api.telegram.org/bot${token}/setMyCommands`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    commands: [
      { command: "start", description: "Начать диалог с DeepAi" },
      { command: "help", description: "Показать помощь" },
      { command: "usage", description: "Показать расход и лимиты" },
      { command: "reset", description: "Очистить контекст диалога" }
    ]
  })
});
const commandsResult = await commandsResponse.json();
if (!commandsResponse.ok || !commandsResult.ok) {
  console.error("Telegram command setup failed:", commandsResult);
  process.exit(1);
}
console.log("Telegram webhook and bot commands configured:", result.description);