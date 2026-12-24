# AMBIK — Spectrum · Field Assistant

Личное веб-приложение («рабочее окно»), которое объединяет три инструмента в одном мобильном интерфейсе:

| Модуль | Что делает |
| --- | --- |
| **Spec** | Отчёт о визите свободным текстом → ИИ разбирает его в структуру → предпросмотр изменений → сохранение в карту и заметки Obsidian. Плюс AI-консультант по вкусам и миксам. |
| **Карта** | Интерактивная векторная карта Баку (OpenStreetMap): статусы точек, поиск, фильтры, «Рядом со мной», «Кого дожать», «План на день» (маршрут), «Аналитика», ручной «+ Визит» без ИИ. |
| **⚙ (в шапке)** | Статус синхронизации («Обновлено в Obsidian» / «Демо — Obsidian не подключён»), статус ИИ, кнопка «Синхронизировать», выход. |

Obsidian используется как скрытая база данных, Google Drive — как слой хранения: вкладки для заметок и хранилища в интерфейсе нет. Каждое сохранение в Spec или на Карте автоматически обновляет заметки Obsidian (визиты, вкусы, контакты, задачи) **на месте по fileId**, поэтому Autosync на телефоне сразу подхватывает изменения.

Стек: Node.js 20+ **без внешних зависимостей** (только встроенные модули), фронтенд — чистые ES-модули и CSS. Работает на **Render Free ($0/мес)**.

## Безопасность и данные

- В репозитории **нет** ключей, паролей, ID файлов Drive и личных данных. В комплекте только явно помеченные **вымышленные демо-данные** (`lib/demo-data.js`), которые показываются, пока Google Drive не настроен.
- Реальные данные загружаются **во время работы** из Google Drive после входа, либо через импорт в Настройках (venues.json, .md, .zip) — импорт хранится только в памяти сервера.
- Диск Render Free эфемерный, поэтому приложение ничего постоянного на диск не пишет: источник правды — Google Drive.
- Все данные закрыты входом по логину/паролю (подписанная HMAC-SHA256 cookie, HttpOnly, SameSite=Lax, Secure по HTTPS).

## Переменные окружения

| Переменная | Обязательно | Описание |
| --- | --- | --- |
| `APP_USER` | да | Логин для входа |
| `APP_PASS` | да | Пароль для входа (или `APP_PASS_HASH` в формате `scrypt$<salt>$<hash>`) |
| `SESSION_SECRET` | да | Случайная строка для подписи сессии (Render генерирует сам) |
| `SESSION_DAYS` | нет | Срок входа в днях (по умолчанию 30) |
| `GOOGLE_CLIENT_ID` | для Drive | OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | для Drive | OAuth client secret |
| `GOOGLE_REFRESH_TOKEN` | для Drive | Refresh token (см. ниже) |
| `DRIVE_OBSIDIAN_FOLDER_ID` | для Drive | ID папки Obsidian vault на Google Drive |
| `DRIVE_BASE_DOC_ID` | нет | ID Google Doc «БАЗА» |
| `DRIVE_VENUES_FILE_ID` | нет | ID файла `venues.json` карты на Drive. Если пусто — приложение найдёт или создаст `spectrum-map-venues.json` в `DRIVE_APP_DATA_FOLDER_ID`, а если и она не задана — внутри папки Obsidian vault (чтобы файл синхронизировался на телефон) |
| `DRIVE_APP_DATA_FOLDER_ID` | нет | Папка, где искать/создавать `spectrum-map-venues.json` |
| `DRIVE_CACHE_TTL` | нет | Кэш Drive в секундах (по умолчанию 120) |
| `AI_PROVIDER` | нет | `auto` (по умолчанию), `gemini`, `groq`, `openrouter` |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | нет | Gemini; модель по умолчанию `gemini-2.5-flash` |
| `GROQ_API_KEY` / `GROQ_MODEL` | нет | Groq; по умолчанию `llama-3.3-70b-versatile` |
| `OPENROUTER_API_KEY` / `OPENROUTER_MODEL` | нет | OpenRouter; по умолчанию `meta-llama/llama-3.3-70b-instruct:free` |

ID файла или папки — это часть ссылки Google Drive: `https://drive.google.com/drive/folders/<ID>` или `https://docs.google.com/document/d/<ID>/edit`.

Если ИИ недоступен (нет ключа или лимит 429), разбор отчёта работает в простом режиме без ИИ, а ручной ввод «+ Визит» работает всегда.

## Google Drive за 5 шагов (бесплатно)

1. [Google Cloud Console](https://console.cloud.google.com/) → создайте проект → **APIs & Services → Library** → включите **Google Drive API**.
2. **OAuth consent screen**: тип *External*, укажите название, добавьте свой аккаунт в *Test users*, затем **Publish app** (иначе токен тестового приложения истекает через 7 дней).
3. **Credentials → Create credentials → OAuth client ID → Desktop app**. Скопируйте Client ID и Client secret.
4. На своём компьютере выполните `node scripts/setup-google-oauth.js`, откройте выданную ссылку, разрешите доступ и вставьте адрес, на который перешёл браузер. Скрипт выведет `GOOGLE_REFRESH_TOKEN`.
5. В Render → **Environment** добавьте `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `DRIVE_OBSIDIAN_FOLDER_ID` (и при желании `DRIVE_BASE_DOC_ID`, `DRIVE_VENUES_FILE_ID`).

Приложению нужен доступ к Drive, чтобы читать и править заметки; ключи хранятся только в переменных окружения Render.

### Совместимость с Autosync на телефоне

Заметки и `venues.json` обновляются **на месте по fileId** (`PATCH /upload/drive/v3/files/{fileId}?uploadType=media`). Файл не пересоздаётся и не дублируется, поэтому Autosync на телефоне видит тот же файл. Новые заметки создаются только по кнопке «Новая заметка».

Перед перезаписью приложение сверяет `modifiedTime`: если заметку успели изменить с телефона, появится предупреждение о конфликте, и можно загрузить версию с Drive или сохранить поверх.

## Деплой на Render Free

1. Загрузите содержимое проекта в репозиторий GitHub (без `.env`).
2. [Render Dashboard](https://dashboard.render.com/) → **New → Blueprint** → выберите репозиторий. Render прочитает `render.yaml` и создаст бесплатный web-сервис `ambik`.
   Без Blueprint: **New → Web Service**, Runtime *Node*, Build Command `echo no-dependencies`, Start Command `node server.js`, Health Check Path `/api/health`, план *Free*.
3. Заполните переменные окружения из таблицы выше (`sync: false` означает «ввести вручную»).
4. Дождитесь деплоя и откройте адрес сервиса. Войдите с `APP_USER` / `APP_PASS`.

Бесплатный сервис Render засыпает после простоя, первый запрос после паузы может занять до минуты. Вход при этом сохраняется.

Альтернатива — Docker: `docker build -t ambik . && docker run -p 3000:3000 --env-file .env ambik`.

## Локальный запуск

```bash
cp .env.example .env   # заполните APP_USER / APP_PASS
node --env-file=.env server.js
# открыть http://localhost:3000
npm test               # smoke-тесты
```

Без `APP_PASS` в режиме разработки вход отключён (в консоли будет предупреждение); при `NODE_ENV=production` без пароля все `/api/*`, кроме `/api/health` и `/api/auth/*`, закрыты.

## Правила данных карты

- Счётчики: **Визиты** — все записи визитов (повторы считаются); **Заведения** — посещённые места; **На карте** — точки с координатами; **Повторные** = визиты − заведения; **В плане** — запланированные.
- Сплошное кольцо маркера — точная точка (`exact`), пунктир — приблизительная (`approximate`). Без координат маркера нет.
- Повторный визит добавляется к существующему заведению и не двигает его точку.
- «План на день»: ближайший сосед + 2-opt, расстояние по прямой; ссылки Google Maps делятся на части не более 11 точек.
- Карта: © OpenStreetMap contributors, [openstreetmap.org/copyright](https://www.openstreetmap.org/copyright).

## Структура

```
server.js                 HTTP-сервер, API, статика, ZIP-импорт
lib/auth.js               вход, cookie, rate limit
lib/ai.js                 Gemini / Groq / OpenRouter
lib/drive.js              Google Drive API v3 (OAuth2)
lib/store.js              данные в памяти: Drive / демо / импорт
lib/spectrum.js           статистика, маршруты, разнесение визита по заметкам, граф
lib/demo-data.js          вымышленные демо-данные
public/                   интерфейс: Spec, Карта, окно статуса (index.html, css, js, data/baku-vector.json)
scripts/setup-google-oauth.js
test/smoke.js
render.yaml, Dockerfile, .env.example
```
