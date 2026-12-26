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

Добавьте `OPENAI_API_KEY` в корневой `.env`. Ключ используется только сервером. Опционально укажите `DATABASE_URL` для сохранения истории Telegram в PostgreSQL. Модель по умолчанию: `gpt-6.3-astra`.

## Возможности чата

- Потоковая выдача ответов: текст появляется по мере генерации модели.
- Markdown и GitHub Flavored Markdown: списки, таблицы, ссылки и блоки кода.
- До 30 отдельных диалогов сохраняются в браузере; можно переключаться между ними.
- Генерацию ответа можно остановить, не теряя уже полученный текст.
- Для публичного развёртывания доступ можно закрыть паролем.
- Контекст Telegram разделён по пользователям даже в групповых чатах; команды `/help` и `/reset`.

## API

- `GET /api/health` — проверка сервиса.
- `POST /api/chat` — обычный JSON-ответ; `POST /api/chat/stream` — потоковый SSE-ответ для интерфейса. Тело `{"messages":[{"role":"user","content":"Привет"}]}`.
- `POST /api/telegram/webhook` — Telegram webhook (при заданном токене).

## Хранение истории

История веб-чата хранится в браузере пользователя. Для постоянного хранения контекста Telegram между перезапусками можно подключить PostgreSQL: задайте `DATABASE_URL` в окружении сервера. При первом запуске таблица создаётся автоматически. Для внешнего PostgreSQL при необходимости установите `DATABASE_SSL=true`. Если база не настроена или недоступна, Telegram использует временное хранилище в памяти процесса.

## Telegram

Поддерживаются команды `/help` и `/reset` для справки и очистки контекста. Если настроен `DATABASE_URL`, контекст Telegram сохраняется в PostgreSQL между перезапусками; без базы используется ограниченный кэш в памяти процесса. История веб-чата хранится локально в браузере.

Задайте `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` и публичный `APP_BASE_URL`, затем выполните:

```bash
pnpm telegram:webhook
```

## Android

Capacitor настроен. После завершения и проверки функций Android-проект генерируется командой `pnpm --filter @deepai/web exec cap add android`, затем синхронизируется через `pnpm android:sync`. APK собирается только на финальном этапе.

## Безопасность

Не коммитьте `.env`, API keys и Telegram tokens. Публичный chat endpoint ограничен rate limit. Дополнительно включите парольную защиту через `APP_ACCESS_PASSWORD`; определите политику хранения данных и проверьте настройки перед публичным production-релизом. Не публикуйте сервис без понимания, что API-вызовы оплачиваются владельцем ключа.

## Защита доступа

Для публичного развёртывания задайте `APP_ACCESS_PASSWORD` в переменных окружения. Интерфейс покажет форму входа, а сервер выдаст подписанную HttpOnly cookie на 7 дней. `SESSION_SECRET` должен быть случайным секретом; Render Blueprint генерирует его автоматически. Не оставляйте `APP_ACCESS_PASSWORD` пустым на публичном сервере, если не хотите открытый доступ к платным API-вызовам.

## Render

В репозитории есть Blueprint `render.yaml`. Для создания сервиса откройте [Render Blueprint](https://dashboard.render.com/blueprint/new?repo=https://github.com/iolgey08-wq/DeepAi), подключите GitHub и задайте секреты `OPENAI_API_KEY`, `APP_ACCESS_PASSWORD`, `TELEGRAM_BOT_TOKEN` и публичный `APP_BASE_URL`. `SESSION_SECRET` генерируется Blueprint автоматически. Для сохранения истории Telegram подключите PostgreSQL и задайте `DATABASE_URL`. По умолчанию выбран бесплатный план Render; он может засыпать при простое.

## CI

GitHub Actions выполняет проверку типов и production-сборку. При необходимости проверку можно запустить вручную: GitHub → Actions → CI → Run workflow.
