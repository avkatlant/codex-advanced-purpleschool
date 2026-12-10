# Проверка библиотек и сопровождения

Проверено 2026-12-11 по локальной дате проекта. Даты коммитов и публикаций ниже — UTC, если источник не указывает иное. Выбор библиотек пока не утверждён. Исходные ответы API временно сохранены в `docs/tmp/link-processing/evidence/`; значимые факты и прямые ссылки перенесены в этот документ.

Недавний релиз, последний тег, обновление README и изменение алгоритма — разные признаки. Проверялись отдельно. Для зрелых активных проектов не выбирались сторонние форки без конкретной причины; при прекращении исходного Go-проекта проверено его рекомендованное продолжение. Оценка нескольких issues не является измерением средней скорости реакции всех сопровождающих.

## Mozilla Readability

- Официальные [репозиторий и README](https://github.com/mozilla/readability), [история изменений](https://github.com/mozilla/readability/blob/main/CHANGELOG.md), [npm metadata](https://registry.npmjs.org/@mozilla%2freadability).
- Проверенная npm-версия **0.6.0**, опубликована **2025-03-03**. В GitHub API Releases нет объектов релизов; это не означает отсутствия npm-публикаций или тегов. Требование npm-пакета — Node >=14, но DOM-реализация требует более новой среды.
- Последний полученный commit main — **2026-07-09**, обновление зависимостей. Последний содержательный commit алгоритма в проверенной выборке — [Improve paragraph wrapping and DOM implementation, 2025-09-29](https://github.com/mozilla/readability/commit/d7949dc47dd9ed9ee1d3b34ffdcf3bce28cde435); июльские изменения уведомлений о лицензии не выдаются за развитие алгоритма.
- Репозиторий не архивирован. [Issue #1048](https://github.com/mozilla/readability/issues/1048), созданный **2026-12-09**, описывает потерю таблицы; дефект воспроизведён. В проверенных комментариях не установлено исправление, готовое для использования. [Issue #1049](https://github.com/mozilla/readability/issues/1049), **2026-12-10**, — автоматический отчёт о JSDOMParser; его утверждения не проверены независимо и не считаются установленной уязвимостью. Выбранный прототип использует jsdom, не встроенный JSDOMParser.
- Лицензия npm-пакета — Apache-2.0; при поставке учитывать LICENSE/NOTICE. Непроверенные форки не предлагаются как готовое исправление таблиц.

**Вывод:** используемый upstream с открытыми дефектами и неторопливыми npm-релизами. Допустим как кандидат с собственным набором регрессий, но обещать сохранение всех таблиц без дополнительной работы нельзя. Readability не выполняет санитарную очистку; это прямо обозначено в [security policy](https://github.com/mozilla/readability/security).

## go-shiori/go-readability и продолжение Readeck

- Старый [официальный репозиторий go-shiori](https://github.com/go-shiori/go-readability) **архивирован** и помечен deprecated. [Commit с предупреждением от 2025-12-05](https://github.com/go-shiori/go-readability/commit/5db1dc9836f0dda58b8112d3a93141b25eeeb454) направляет на `codeberg.org/readeck/go-readability/v2`. [Обсуждение #102](https://github.com/go-shiori/go-readability/issues/102) содержит ответ сопровождающего от **2025-11-03** об отсутствии работы над обновлением алгоритма и поиске поддержки. Старый пакет не рекомендован.
- Проверенное продолжение: [репозиторий Readeck](https://codeberg.org/readeck/go-readability), [README ветки v2](https://codeberg.org/readeck/go-readability/src/branch/v2/README.md), [API](https://pkg.go.dev/codeberg.org/readeck/go-readability/v2).
- Версия для прототипа — **v2.1.3**, тег от **2026-09-30** по [Go proxy](https://proxy.golang.org/codeberg.org/readeck/go-readability/v2/@v/v2.1.3.info). В списке оформленных [Codeberg releases](https://codeberg.org/readeck/go-readability/releases) последним был v2.1.2 от **2026-06-18**; новый тег нельзя ошибочно датировать по этому списку.
- Активная разработка v2 находится в отдельной ветке. Содержательное изменение [SVG phrasing от 2026-09-22](https://codeberg.org/readeck/go-readability/commit/6aa71cc97004a067f3164e975f9c7f5322b37e75) принято [PR #25](https://codeberg.org/readeck/go-readability/pulls/25) **2026-09-30**. Состояние main июня не отражает последнюю работу v2. [Открытый issue #21](https://codeberg.org/readeck/go-readability/issues/21) касается обрезанного содержимого.
- Не архивирован; MIT; [go.mod v2.1.3](https://proxy.golang.org/codeberg.org/readeck/go-readability/v2/@v/v2.1.3.mod) требует Go 1.23.0. В API v2 `Title()` и `RenderHTML()` вместо полей из старых примеров. Модуль собран на Go 1.24.2 отдельно от приложения.

**Вывод:** проверенное сопровождаемое продолжение, совместимое с проектным Go 1.26. Однако воспроизводит тот же дефект таблиц, что Mozilla; замена upstream не является исправлением качества.

## jsdom

- Официальные [репозиторий и документация](https://github.com/jsdom/jsdom), [npm metadata](https://registry.npmjs.org/jsdom).
- Последний стабильный [релиз v31.1.0](https://github.com/jsdom/jsdom/releases/tag/v31.1.0) — **2026-12-10**. Содержательный [PR #4503 DOMQuad/DOMRectList](https://github.com/jsdom/jsdom/pull/4503) принят **2026-12-10**; в тот же день приняты [PR #4502](https://github.com/jsdom/jsdom/pull/4502) и [#4501](https://github.com/jsdom/jsdom/pull/4501). Это проверенные признаки работы с изменениями, не только движения зависимостей.
- В прототипе закреплена **31.0.1**. Её объявленный диапазон Node — `^22.22.2 || ^24.15.0 || >=26.0.0`. Локальный Node 24.13.1 за пределами диапазона, хотя опытный запуск состоялся. Статическая часть повторена успешно на **Node 24.24.0** в существующем образе frontend. Production должен использовать поддерживаемую закреплённую комбинацию.
- Репозиторий не архивирован. [LICENSE](https://github.com/jsdom/jsdom/blob/main/LICENSE.txt) содержит MIT и дополнительные уведомления о включённых данных; значение `NOASSERTION` в GitHub metadata нельзя принимать за отсутствие лицензии.
- По умолчанию в прототипе не включены `runScripts` и загрузка внешних ресурсов. jsdom не используется для запуска недоверенного JavaScript вместо браузера. Поддерживаемые upstream и свежие PR не дают основания выбирать сторонний форк.

**Вывод:** активная DOM-реализация, но совместимость с конкретной версией Node обязательна. Обновлять вместе с DOMPurify и контрольным набором, а не независимо вслепую.

## DOMPurify

- Официальные [репозиторий, README и server guidance](https://github.com/cure53/DOMPurify), [npm metadata](https://registry.npmjs.org/dompurify).
- Проверенная версия и последний стабильный [релиз 3.5.1](https://github.com/cure53/DOMPurify/releases/tag/3.5.1) — **2026-12-02**. Содержательное исправление [обработки body с текстом и комментарием](https://github.com/cure53/DOMPurify/commit/67da4ffead0130404b4338a942da6eed193c0406) — **2026-12-02**; [исправление исключения для node input](https://github.com/cure53/DOMPurify/commit/add921877dc34e71d5ed22e13facf79043c15b3a) — **2026-12-01**.
- Последний просмотренный commit main — **2026-12-08**, очистка dist. [PR #1776](https://github.com/cure53/DOMPurify/pull/1776) принят в этот день, [#1775](https://github.com/cure53/DOMPurify/pull/1775) — **2026-12-06**. Подтверждена обработка PR; статистика ответов на все issues не измерялась.
- Не архивирован. Выбор лицензии Apache-2.0 или MPL-2.0 указан в пакете и [LICENSE](https://github.com/cure53/DOMPurify/blob/main/LICENSE); это не лицензия jsdom.
- Серверная документация требует актуальной DOM-реализации и предупреждает, что последующие изменения очищенной разметки могут нарушить защиту. Пять образцов атак удалены в прототипе; это не доказательство отсутствия всех обходов.

**Вывод:** предпочтительный кандидат для выбранного Node-контура. Нужны обновления безопасности и собственная ограниченная политика HTML. Форк без доказанного преимущества не нужен.

## bluemonday

- Официальные [репозиторий и README](https://github.com/microcosm-cc/bluemonday), [версии Go](https://pkg.go.dev/github.com/microcosm-cc/bluemonday?tab=versions).
- Последний найденный тег и версия прототипа — **v1.0.27 от 2024-07-04**, подтверждён [Go proxy](https://proxy.golang.org/github.com/microcosm-cc/bluemonday/@v/v1.0.27.info). При этом GitHub Releases latest показывает v1.0.26 от **2023-10-12**. Это отличие публикации тега от оформленного релиза, а не основание использовать старую версию.
- Последнее содержательное изменение в полученной истории — [поддержка transparent color, 2025-04-04](https://github.com/microcosm-cc/bluemonday/commit/aba082a57c7522316c772ab0dec7e5dbc9833bfa). Репозиторий не архивирован; лицензия BSD-3-Clause.
- Среди незакрытых вопросов — [длительная очистка #225](https://github.com/microcosm-cc/bluemonday/issues/225), а среди PR — [ограничение экспоненциальной работы CSS #233](https://github.com/microcosm-cc/bluemonday/pull/233). В просмотренном списке есть открытые обращения без комментариев; обещания оперативного исправления не установлено. Утверждения об уязвимости конкретного production-сценария по этим обращениям не делаются.
- Поиск поддерживаемых форков не установил готовую проверенную замену, которую можно рекомендовать вместо upstream. Это пробел исследования, а не утверждение, что таких форков нигде не существует. Прототип проверял исходный v1.0.27.

**Вывод:** рабочий кандидат для Go, но слабее сигнал сопровождения. Сам по себе давний тег не доказывает заброшенность; сочетание редких изменений и неразрешённых вопросов повышает стоимость принятия зависимости. При выборе нужны ограничения ресурсов и политика без исходного CSS.

## Playwright

- Официальные [репозиторий](https://github.com/microsoft/playwright), [документация](https://playwright.dev/docs/intro), [Docker/crawling guidance](https://playwright.dev/docs/docker).
- Последний стабильный [релиз v1.65.2](https://github.com/microsoft/playwright/releases/tag/v1.65.2) — **2026-12-01**. Это та же версия, что в `web/package.json` и прототипах. Содержательное [исправление tracing](https://github.com/microsoft/playwright/commit/e101a80f285cdcc973b9281b8e06b05c797dfc4e) — **2026-12-10**.
- В [issue #44626](https://github.com/microsoft/playwright/issues/44626#issuecomment-7594916807) сопровождающий **2026-12-10** подтвердил воспроизведение проблемы offscreen iframe в WebKit и объяснил причину. Это свидетельство реакции по конкретному случаю, не обещание SLA.
- Не архивирован, Apache-2.0. Сторонний форк не нужен. Требует совместимого браузерного binary; проверен Chromium **159.0.8154.6** из локального набора.
- Документация указывает, что [маршрутизация может не перехватить запросы Service Worker](https://playwright.dev/docs/api/class-browsercontext#browser-context-route). В прототипе `serviceWorkers:'block'`, но это не полноценная SSRF-защита. Требования изоляции недоверенных сайтов отличаются от запуска доверенных e2e.

**Вывод:** активный и уже используемый инструмент, предпочтительный для Q2 и Q9. Нельзя переносить тестовый запуск с отключённым sandbox в production-контур загрузки сайтов.

## chromedp

- Официальные [репозиторий/README](https://github.com/chromedp/chromedp) и [API](https://pkg.go.dev/github.com/chromedp/chromedp).
- Последний стабильный [релиз v0.24.8](https://github.com/chromedp/chromedp/releases/tag/v0.24.8) — **2026-12-08**. В тот же день история содержит изменения таймаута начального ответа браузера и обновление CDP. [go.mod этой версии](https://github.com/chromedp/chromedp/blob/v0.24.8/go.mod) требует Go 1.25; проектный 1.26 подходит, локального 1.24.2 недостаточно для этой версии без другой toolchain.
- Не архивирован, MIT. В API issues не вернулись обсуждения, а интерфейс репозитория направляет в [Discussions](https://github.com/chromedp/chromedp/discussions). Последовательная реакция сопровождающих на проблемы в Discussions не подтверждена; это ограничение проверки. Свежие изменения кода и релиз подтверждены независимо от этого пробела.
- Не запускался в прототипе; способность работать через CDP следует из официального API. Форк не выбран.

**Вывод:** жизнеспособная Go-альтернатива Playwright. Потребуется больше своего кода для условий ожидания и тестовой инфраструктуры; реальная производительность относительно Playwright не измерялась.

## PDF.js

- Официальные [репозиторий](https://github.com/mozilla/pdf.js), [документация](https://mozilla.github.io/pdf.js/), [примеры](https://mozilla.github.io/pdf.js/examples/).
- Проверенная версия и последний стабильный [релиз v6.5.438](https://github.com/mozilla/pdf.js/releases/tag/v6.5.438) — **2026-11-01**. Содержательный [commit обработки ActualText](https://github.com/mozilla/pdf.js/commit/10335e90ef5dbb4f9f97e72a7b58dca192db552e) — **2026-12-10**, соответствующий [PR #22733](https://github.com/mozilla/pdf.js/pull/22733) принят в этот день; также принят [PR #22727](https://github.com/mozilla/pdf.js/pull/22727) по исправлению отображения шрифтов.
- Не архивирован, Apache-2.0. Проверены активная работа над рендерингом и принятые PR; единичные ответы в issues не используются как метрика всей поддержки. Сторонние React-обёртки и форки не добавлялись: потребность в них не установлена.
- В прототипе `pdfjs-dist` с собственным worker отрисовал локальный документ и отверг повреждённый. PDF scripting не включался. Пароль, сканы, диапазонные запросы и память мобильных устройств остаются непроверенными.

**Вывод:** активный кандидат для собственного просмотра. Готовая canvas-страница не заменяет навигацию, доступность и обработку ошибок читателя.

## River и существующий pgx

- River: [репозиторий](https://github.com/riverqueue/river), [документация](https://riverqueue.com/docs), [релиз v0.51.2 от 2026-11-09](https://github.com/riverqueue/river/releases/tag/v0.51.2). Содержательное Go-исправление [мутации аргументов JobListParams](https://github.com/riverqueue/river/commit/6a1d035f04731c761b90ac450a4e1a375f8ea331) — **2026-11-06**. В ноябре есть более новые вспомогательные коммиты других языков, они не выдаются за Go-исправления.
- Репозиторий не архивирован. Core — MPL-2.0; Pro отдельно. [go.mod v0.51.2](https://github.com/riverqueue/river/blob/v0.51.2/go.mod) использует Go 1.26.0 и toolchain 1.26.6. Проектный Go 1.26 подходит по семейству версий; точная сборка с зависимостями приложения не проверялась.
- [Открытый вопрос #1183](https://github.com/riverqueue/river/issues/1183) касается исключения running из правил уникальности, [#1608](https://github.com/riverqueue/river/issues/1608) — документации jitter. Уникальность очереди не заменяет уникальность карточки. По документации [повторы](https://riverqueue.com/docs/job-retries) включены по умолчанию, а [unique jobs](https://riverqueue.com/docs/unique-jobs) всё равно выполняются как минимум один раз. В прототипе River не запускался; настройка без повторов и rescue требует проверки, если выбран B.
- pgx уже присутствует в проекте как **v5.13.0**, тег от **2026-11-11** по [Go proxy](https://proxy.golang.org/github.com/jackc/pgx/v5/@v/v5.13.0.info). [Официальный репозиторий](https://github.com/jackc/pgx) не архивирован, MIT; содержательный [commit очереди pipeline-запросов](https://github.com/jackc/pgx/commit/4fcdf1f50723f985fdb32ad22a0113a1f91b88d0) — **2026-12-04**. Последний оформленный GitHub Release в полученном API был v5.11.0 от 2026-09-07; это не основание понижать версию проекта.

**Вывод:** River сопровождается и подходит как вариант роста очереди. Для первой версии рекомендованы существующий pgx и явные SQL-переходы, поскольку требуется один тип работы и строго ручной повтор. Новых очередей или брокеров для этого решения не нужно.

## MinIO

Дополнение после выбора пользователем S3-хранилища MinIO, проверено 2026-12-11.

- Официальные [репозиторий и README](https://github.com/minio/minio) сообщают о прекращении сопровождения; репозиторий архивирован **2026-04-25**. GitHub API также вернул `archived:true`.
- Последний commit default branch по API — [2026-02-12](https://github.com/minio/minio/commit/7aac2a2c5b7c882e68c1ce017d8256be2feea27f). Поле pushed_at от 2026-04-24 не выдаётся за дату содержательного изменения кода.
- Последний оформленный [релиз RELEASE.2025-10-15T17-29-55Z](https://github.com/minio/minio/releases/tag/RELEASE.2025-10-15T17-29-55Z) опубликован **2025-10-16**. README описывает source-only community distribution; наличие пригодного поддерживаемого Docker-образа не установлено.
- Лицензия community upstream — AGPL-3.0. Из архивного репозитория нельзя вывести обещание текущего сопровождения issues или будущих исправлений.
- Публичные форки, включая [pgsty/minio](https://github.com/pgsty/minio), не прошли достаточную проверку: страница этого форка не открылась веб-инструментом. Он не предлагается как уже проверенная замена. Коммерческая поставка и форк не равнозначны исходному community upstream и требуют отдельного выбора.

**Вывод:** пользовательский выбор MinIO принят в Q4. Поставка и образ затем уточнены пользователем — см. «Принятая поставка alpine/minio» ниже; состояние upstream и план обновлений остаются отдельным эксплуатационным вопросом. Прототип записи/чтения/удаления объектов, приватности и Range-выдачи PDF не выполнен. Эти вопросы не закрываются фактом поддержки протокола S3.

### Проверка Docker Hub после уточнения пользователя

Пользователь выбрал последний релиз с Docker Hub. На 2026-12-11:

- [API официального репозитория](https://hub.docker.com/v2/repositories/minio/minio/) и [список его тегов](https://hub.docker.com/v2/repositories/minio/minio/tags?page_size=10&ordering=last_updated) ответили HTTP 404. Docker Registry для `latest`, `RELEASE.2025-10-15T17-29-55Z` и `RELEASE.2025-09-07T16-13-09Z` ответил 401 после получения anonymous pull token. Это подтверждает недоступность публичного получения в текущей проверке, но само по себе не доказывает отсутствие частного доступа.
- [Список тегов pgsty/minio](https://hub.docker.com/v2/repositories/pgsty/minio/tags?page_size=5&ordering=last_updated) доступен. `latest` совпадает с `RELEASE.2026-08-04T00-00-00Z`, опубликованным 2026-08-04, digest `sha256:b6bfe7239bfc83fb90d31612d9704d86039dd714f7904b3f1ad68f211e602372`. Выбор этого издателя не подтверждён.
- Официальный [GitHub API pgsty/minio](https://api.github.com/repos/pgsty/minio) теперь указывает на [pgsty/silo](https://github.com/pgsty/silo), не архивирован. Его [GitHub releases](https://github.com/pgsty/silo/releases) уже содержат релиз от 2026-12-07; нельзя объявлять августовский Docker Hub-тег последним релизом всего форка. Полное сравнение сопровождения и прототип S3 не выполнены.
- `bitnamilegacy/minio` также отвечает на запрос тегов, но просмотренные публикации датированы 2025-08-19; он не выбран как замена. Ни один сторонний образ не был запущен или добавлен в Compose.

### Принятая поставка alpine/minio

Пользователь явно указал следующий образ; выбор поставки и версии принят:

```yaml
image: docker.io/alpine/minio:RELEASE.2025-10-15T17-29-55Z@sha256:cf23643a6cf9ce159c57643ceb88279e431262282428c9e0bf3a7ef1a97e84b4
```

Проверка 2026-12-11: [Docker Hub tag API](https://hub.docker.com/v2/repositories/alpine/minio/tags/RELEASE.2025-10-15T17-29-55Z) сообщил тот же digest, обновление тега — 2025-10-25. Docker Registry ответил HTTP 200 на запросы по тегу и digest; оба вернули указанный manifest index, содержащий linux/amd64 и linux/arm64. Это проверка метаданных поставки, не запуск MinIO.

[Страница Docker Hub](https://hub.docker.com/r/alpine/minio) ссылается на [репозиторий сборки alpine-docker/minio](https://github.com/alpine-docker/minio) и описывает автоматическую сборку upstream-релизов; рекомендует конкретный release tag вместо плавающего `latest-release`. Факт закрепления образа не означает, что исходный community upstream возобновил сопровождение. Предложенный ранее pgsty/minio не выбран; уточнение выбора издателя больше не требуется. SDK затем выбран по поручению пользователя (см. «Клиентский S3 SDK»); интеграция S3, приватность объектов и Range-выдача остаются предметом проверки.

## Клиентский S3 SDK

Дополнение 2026-12-11. Пользователь поручил выбирать рекомендованные технические варианты самостоятельно.

| Критерий | AWS SDK for Go v2 | MinIO Go SDK |
| --- | --- | --- |
| Исследованная версия | S3 v1.118.0, [публикация 2026-12-09](https://proxy.golang.org/github.com/aws/aws-sdk-go-v2/service/s3/@v/v1.118.0.info) | v7.4.1, [релиз 2026-10-12](https://github.com/minio/minio-go/releases/tag/v7.4.1) |
| Минимум Go | [Go 1.24](https://proxy.golang.org/github.com/aws/aws-sdk-go-v2/service/s3/@v/v1.118.0.mod) | [Go 1.26.0](https://proxy.golang.org/github.com/minio/minio-go/v7/@v/v7.4.1.mod) |
| Соответствие | Общий S3-клиент, собственный endpoint; нужны совместимые настройки MinIO | S3-совместимый клиент с MinIO-ориентированным API |
| Цена внедрения | Несколько модулей, endpoint/path-style и checksum требуют проверки | Прямой клиент, собственный набор зависимостей |
| Лицензия и состояние | Apache-2.0; репозиторий не архивирован | Apache-2.0; репозиторий не архивирован |

Официальные источники AWS: [репозиторий](https://github.com/aws/aws-sdk-go-v2), [настройка endpoint](https://docs.aws.amazon.com/sdk-for-go/v2/developer-guide/configure-endpoints.html), [checksum](https://docs.aws.amazon.com/sdk-for-go/v2/developer-guide/s3-checksums.html). Проверены [изменения generated clients от 2026-12-09](https://github.com/aws/aws-sdk-go-v2/commit/0e7896dbad471ffc0510d0ada8dec9ec8812e7eb), [обновление сопровождающих 2026-12-10](https://github.com/aws/aws-sdk-go-v2/pull/3674) и [открытый PR #3675](https://github.com/aws/aws-sdk-go-v2/pull/3675). Последнее изменение кода в этой короткой выборке автоматизировано; принятие PR сопровождающих — отдельный сигнал. Документация и Context7 подтверждают настройку BaseEndpoint; они не доказывают совместимость конкретной версии с нашим образом.

Официальные источники MinIO SDK: [репозиторий и документация](https://github.com/minio/minio-go). Проверены [GetPart от 2026-12-09](https://github.com/minio/minio-go/commit/f79cdb3dde9847af34009f1847d6453cc45c02ad), [исправление PostPolicy от 2026-12-08](https://github.com/minio/minio-go/commit/757ed4c3d893994c06bb37b21c78c40a9964e6af) и закрытый [PR #2369](https://github.com/minio/minio-go/pull/2369). SDK продолжает развиваться; архивирование серверного minio/minio нельзя переносить на minio-go. Оба upstream активны, оснований искать сторонний форк SDK не установлено.

**Решение по поручению пользователя:** AWS SDK for Go v2 для общего S3-контракта и возможности сменить endpoint без смены клиентского подхода. Это выбор клиента, не хранилища: выбранный MinIO сохраняется. В проект пакеты пока не добавлены. Сборка с зависимостями приложения и интеграция с MinIO не выполнены; версия S3 v1.118.0 остаётся исследованным кандидатом до проверки подписи, checksum, path-style, Range и ошибок. Для этих свойств нужен отдельный изолированный прототип до утверждения пригодности реализации. Выбор SDK не меняет запрет автоматического повтора неудачной загрузки исходной статьи.
