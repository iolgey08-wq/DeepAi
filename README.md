# DeepAi

DeepAi — ИИ-ассистент для Web, Android и Telegram на базе **GPT-6.3 Astra**.

## Архитектура

- `apps/web` — адаптивный React + Vite клиент.
- `apps/server` — Express API, OpenAI Responses API и Telegram webhook.
- `apps/web/capacitor.config.ts` — конфигурация Android-клиента на Capacitor.
- `render.yaml` — Render Blueprint.
- `.github/workflows/ci.yml` — автоматическая проверка типов и сборки.

## Быстрый старт

Требуется Node.js 20+ и pnpm 10.

```bash
corepack enable
cp .env.example .env
pnpm install
pnpm dev
```

Веб-клиент: `http://localhost:5173`; API: `http://localhost:3000`.

Добавьте `OPENAI_API_KEY` в корневой `.env`. Ключ используется только сервером. Модель по умолчанию: `gpt-6.3-astra`.

## API

- `GET /api/health` — проверка сервиса.
- `POST /api/chat` — тело `{"messages":[{"role":"user","content":"Привет"}]}`.
- `POST /api/telegram/webhook` — Telegram webhook (при заданном токене).

## Telegram

Поддерживается команда `/reset` для очистки контекста. Контекст Telegram хранится в памяти процесса и сбрасывается при перезапуске сервера; история веб-чата хранится локально в браузере.

Задайте `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` и публичный `APP_BASE_URL`, затем выполните:

```bash
node scripts/set-telegram-webhook.mjs
```

## Android

Capacitor настроен. После завершения и проверки функций Android-проект генерируется командой `pnpm --filter @deepai/web exec cap add android`, затем синхронизируется через `pnpm android:sync`. APK собирается только на финальном этапе.

## Безопасность

Не коммитьте `.env`, API keys и Telegram tokens. Публичный chat endpoint ограничен rate limit. Перед production-релизом необходимы авторизация, хранение истории диалогов и расширенные тесты.
