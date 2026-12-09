# Список для чтения

Монорепозиторий приложения для сохранения ссылок на статьи и чтения позже.

| Каталог | Назначение |
| --- | --- |
| `web/` | Фронтенд на Next.js с App Router и TypeScript |
| `backend/api/` | HTTP API на Go |
| `backend/worker/` | Место для отдельного приложения фоновой обработки ссылок |
| `infra/postgres/init/` | SQL, который включает pgvector при первом запуске базы |

## Локальный запуск

Понадобятся Make и Docker с Compose.

Из корня репозитория запустите весь проект.

```sh
make dev
```

Команда собирает образы API и фронтенда, запускает их вместе с PostgreSQL и ждёт, пока все три контейнера пройдут проверку готовности. После изменения исходников запустите `make dev` повторно, чтобы пересобрать образы.

- `make logs` показывает логи всех сервисов.
- `make stop` останавливает все три контейнера. Данные PostgreSQL сохраняются в томе Docker.
- `make db` запускает только PostgreSQL. `make db-stop` останавливает его.

Для локальной разработки по умолчанию используется строка подключения `postgresql://readlater:readlater@127.0.0.1:5432/readlater`. Параметры можно переопределить в корневом `.env` через `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` и `POSTGRES_PORT`. Docker применяет параметры создания базы при инициализации тома.

Фронтенд доступен на `http://127.0.0.1:3000`. Запрос `curl -fsS http://127.0.0.1:8080/healthz` проверяет, что API отвечает. Порты на хосте настраиваются через `WEB_PORT` и `API_PORT` в корневом `.env`.

При старте API автоматически применяет SQL-миграции из `backend/api/internal/database/migrations/`. Таблица `schema_migrations` хранит список применённых миграций. Compose передаёт API параметры подключения к PostgreSQL. При отдельном запуске командой `go -C backend/api run ./cmd/api` можно задать `DATABASE_URL`.

## Git-хуки

После клонирования установите зависимости фронтенда и хуки из корня репозитория.

```sh
pnpm --dir web install --frozen-lockfile
pnpm --dir web exec lefthook install
```

- `pre-commit` форматирует подготовленные к коммиту Go-файлы через `gofmt` и файлы фронтенда через Prettier, обновляет их в индексе, затем запускает `go vet`, ESLint и проверку типов TypeScript.
- `pre-push` запускает `make test`. Команда собирает API, дожидается готовности API и PostgreSQL и запускает все Go-тесты, включая интеграционные. Для неё нужен запущенный Docker. Браузерные тесты запускаются отдельно через `pnpm --dir web test:e2e`.

## Структура Go API

| Путь в `backend/api/` | Назначение |
| --- | --- |
| `cmd/api/` | Точка входа HTTP-сервера и подключение маршрутов |
| `internal/registration/` | Регистрация пользователей |
| `internal/database/` | Автомиграции и SQL-файлы |
| `internal/articleurl/` | Нормализация ссылок на статьи и её модульные тесты |
| `integration/` | HTTP-тесты запущенного API |

## Регистрация

Форма регистрации доступна по адресу `http://127.0.0.1:3000/register`. Next.js передаёт запрос в Go API с сервера. При запуске фронтенда вне Docker можно указать `API_ORIGIN`, если Go API работает по адресу, отличному от `http://127.0.0.1:8080`.

### Сквозные тесты формы

Из корня репозитория запустите приложение, установите зависимости фронтенда и Chromium для Playwright.

```sh
make dev
pnpm --dir web install --frozen-lockfile
pnpm --dir web exec playwright install chromium
pnpm --dir web test:e2e
```

Для прогона с записью видео используйте следующую команду. Новый прогон с записью заменяет содержимое `tmp/playwright/recordings/`. Тесты регистрации через Go API создают пользователей со случайными адресами в локальной базе.

```sh
pnpm --dir web test:e2e:record registration.spec.ts
```

`POST /v1/auth/register` принимает JSON с полями `email` и `password`. Email сохраняется в нижнем регистре без пробелов по краям. Минимальная длина пароля составляет 8 символов Unicode. В базе хранится хеш пароля.

| Статус | Ответ |
| --- | --- |
| `201 Created` | `id` и нормализованный `email` |
| `400 Bad Request` | Поле `code` со значением `invalid_email`, `invalid_password` или `invalid_json` |
| `409 Conflict` | Поле `code` со значением `email_already_registered` |

После `make dev` интеграционные тесты можно запустить с хоста через Go 1.26 или новее. По умолчанию тесты обращаются к `http://127.0.0.1:8080`. Для другого локального порта задайте `REGISTRATION_TEST_API_URL`. Тесты создают пользователей со случайными адресами в тестируемой базе.

```sh
go -C backend/api test -tags integration -run '^TestRegistration$' -count=1 ./...
```

## Вход

Форма входа доступна по адресу `http://127.0.0.1:3000/login`. Next.js передаёт запрос Go API и возвращает браузеру сессионную cookie.

`POST /v1/auth/login` принимает `application/json` с полями `email` и `password`. Для email действуют те же правила, что при регистрации. Пароль сравнивается посимвольно, с учётом регистра и пробелов.

| Статус | Ответ |
| --- | --- |
| `200 OK` | `id`, нормализованный `email` и cookie `session` со сроком действия 7 дней |
| `400 Bad Request` | `invalid_json`, `invalid_email` или `invalid_password` |
| `401 Unauthorized` | `invalid_credentials` при неверном пароле или неизвестном email |

Cookie использует `HttpOnly`, `SameSite=Lax` и `Path=/`. В PostgreSQL сохраняется SHA-256-хеш случайного токена и срок действия сессии. Для локального HTTP Docker Compose задаёт `SESSION_COOKIE_SECURE=false`. При использовании Compose за HTTPS-прокси задайте `SESSION_COOKIE_SECURE=true`.

После запуска API проверьте вход командой ниже. Тесты создают пользователей со случайными адресами. Для другого адреса API используйте `LOGIN_TEST_API_URL`.

```sh
go -C backend/api test -tags integration -run '^TestLogin' -count=1 ./integration
```

## Проверка PostgreSQL

Проверьте расширение и операцию над векторами.

```sh
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL'
SELECT extversion FROM pg_extension WHERE extname = 'vector';
SELECT '[1,2]'::vector <-> '[4,6]'::vector AS distance;
SQL
```

Хранение ссылок, обработка статей и векторный поиск появятся после добавления прикладной схемы и воркера.
