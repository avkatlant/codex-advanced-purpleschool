# Прототипы: входные данные, команды и результаты

Дата исследования: 2026-12-11. Связанные [решения Q1–Q9](decisions.md). Исходники и конфигурация ниже являются частью отчёта, а не изменениями приложения. Рабочие файлы находились в игнорируемом `docs/tmp/link-processing/`. Никакие зависимости приложения или данные рабочей БД не менялись.

## Проверяемые гипотезы

| Опыт | Ожидание | Фактический результат |
| --- | --- | --- |
| HTML с оформлением | Оба экстрактора сохраняют содержимое статьи и оформление | На собственном примере сохранены h2, список, цитата, код, обычная таблица, figure, подпись, картинка и относительная ссылка; удалены контрольные маркеры меню, рекламы и комментария |
| Пограничная таблица | Таблица остаётся таблицей при 24 и 25 символах в ячейке | При 24 — сохранена; при 25 — оба экстрактора возвращают строки без table. Проверка не пройдена |
| Анонс и полнота | Определить, можно ли полагаться на результат parse как доказательство полноты | Mozilla вернул объект с 188 символами анонса, без поля полноты. Полнота не доказана |
| Очистка HTML | Удалить выбранные активные конструкции, сохранив таблицу, код и картинку | DOMPurify и bluemonday удалили проверенные script, onerror, javascript-URL, iframe и svg. Это ограниченный набор образцов, не аудит XSS |
| JavaScript | HTTP получает оболочку; браузер после выполнения JS — статью | Воспроизведено на локальной странице с задержкой 400 мс |
| Независимость копии | После остановки источника текст и картинка доступны из собственной копии | Успешно: исходный сервер остановлен, другой сервер отдаёт сохранённые HTML и PNG |
| PDF.js | Загрузить и отрисовать сохранённый PDF, отклонить повреждённый | Успешно: 1 страница 200×200, текст Hello, world!, нет Title; повреждённый файл отклонён |
| Получение заданий | Две конкурирующие SQL-сессии не получают одну строку | При удерживаемой блокировке получены разные ID: 1 и 2 |
| Публикация | Старый номер попытки, удаление и срок не допускают поздней публикации | Каждый UPDATE вернул 0 строк; просроченная обрабатываемая строка переведена в ошибку |
| Пагинация | Новая строка между запросами не повторяет карточку | Курсор вернул 5…1 без повторов. OFFSET повторил ID 6 |
| Дубли по владельцу | Один владелец не получает повтор URL, другой может сохранить тот же URL | После трёх вставок осталось две строки — по одной на владельца |
| Проверка адреса | Проверить достаточность IsPrivate/IsGlobalUnicast | Недостаточно: private 10.0.0.1 считается global unicast; 100.100.100.100 — global и не private. Нужна отдельная политика специальных сетей |

## Среда и замеры

- macOS arm64; host Go 1.24.2, Node 24.13.1, pnpm 11.10.0.
- Изолированный PostgreSQL 17.12 arm64 запущен из уже имеющегося `pgvector/pgvector:pg17`, без сети, портов и томов. Это не контейнер БД приложения. После проверки автоматически удалён.
- Прямые Node-зависимости закреплены: @mozilla/readability 0.6.0, dompurify 3.5.1, jsdom 31.0.1, playwright 1.65.2, pdfjs-dist 6.5.438. Снимок manifest/lock ниже сохраняет и разрешённые транзитивные версии.
- У jsdom 31.0.1 Node 24.13.1 вне объявленного диапазона. Для подтверждения статического извлечения и очистки опыт повторён в существующем frontend-образе с Node 24.24.0, без сети. Production не должен использовать исходную неподдерживаемую комбинацию.
- Chromium 159.0.8154.6. Локальный headless-запуск потребовал выхода из sandbox macOS после отказа MachPortRendezvous. В тесте разрешался только локальный источник; запуск не является образцом изоляции production.

Один host-запуск: статический разбор 63 мс, запуск браузера 308 мс, динамическая загрузка/ожидание/извлечение 535 мс, включая заданную фикстурой задержку 400 мс. В поддерживаемом Node 24.24.0 статический разбор занял 158 мс. Readeck на host Go разобрал собственную статью за 3.161 мс. Это одиночные наблюдения разных сред, не корректный сравнительный бенчмарк и не проверка срока 30 секунд под нагрузкой.

Полный Node-опыт записал 21 положительное наблюдение из 22; отрицательное — утрата таблицы. «Анонс вернулся объектом» считается положительным наблюдением для исследовательской гипотезы, а не успешным продуктовым поведением.

## Минимальное воспроизведение

Сохранить блоки исходников ниже по указанным путям. Для фикстур не нужны реальные пользовательские данные. Использовать поддерживаемую версию Node, например 24.24.0, Go >=1.24 для данного прототипа и Docker. Установка зависимостей ограничена временным каталогом.

```sh
pnpm --dir docs/tmp/link-processing/prototype install --frozen-lockfile
node docs/tmp/link-processing/prototype/probe.mjs
node docs/tmp/link-processing/prototype/pdf-probe.mjs
```

PDF-образец необходимо получить из [закреплённого upstream v6.5.438](https://raw.githubusercontent.com/mozilla/pdf.js/v6.5.438/examples/learning/helloworld.pdf) и сохранить как `docs/tmp/link-processing/evidence/pdf-sample.pdf`. Этот образец распространяется upstream; при переносе фикстуры в проект сохраняются его лицензия и происхождение.

Размер проверенного PDF: 678 байт; SHA-256: `c9efcaa374939ff19fc37974131f1db6d457eb942700c02a63fc9dda983e1400`.

Go-прототип запускается отдельно от Go-модуля приложения:

```sh
go -C docs/tmp/link-processing/prototype/go mod download
go -C docs/tmp/link-processing/prototype/go run .
```

Проверка поддерживаемого Node в существующем frontend-образе выполнялась так; имя образа относится к текущему локальному проекту:

```sh
docker run --rm --pull never --network none -e STATIC_ONLY=1 -v "$PWD/docs/tmp/link-processing/prototype:/research" -w /research --entrypoint node codex-advanced-purpleschool-web probe.mjs
```

SQL-прототип требует отдельного временного контейнера. Скрипт проверяет готовность, выполняет опыт и в `finally` останавливает именно этот контейнер:

```sh
docker run --rm --pull never --name readlater-research-q7 --network none --memory 256m --cpus 1 -e POSTGRES_PASSWORD=research-only -d pgvector/pgvector:pg17
python3 docs/tmp/link-processing/queue-probe.py
```

Исследование нормализации выполнено копией `backend/api/internal/articleurl/normalize.go`, где изменено только имя package на main. Поведение не переписывалось вручную. Рядом сохраняется приведённый ниже `normalize/probe.go`; запуск:

```sh
go run docs/tmp/link-processing/normalize/normalize.go docs/tmp/link-processing/normalize/probe.go
```

| Вход | Фактический результат |
| --- | --- |
| `http://EXAMPLE.com/a?utm_source=x#part` | `https://example.com/a` |
| `https://example.com/a?b=2&a=1` | Порядок параметров сохранён |
| `https://example.com/a?a=1&b=2` | Порядок параметров сохранён; отличается от предыдущего ключа |
| `https://user:password@example.com/a` | Userinfo сохранён; отдельная проверка безопасности необходима |
| `https://127.0.0.1/a` | Адрес принят функцией нормализации |
| `https://example.com:443/a` | Порт сохранён |
| `example.com/a` | Ошибка: нужен абсолютный HTTP/HTTPS-адрес |

## Значимые результаты без временных файлов

Таблица с 25 символами возвращается в такой структуре у обоих экстракторов:

```html
<div id="readability-page-1" class="page"><div><tr><td>xxxxxxxxxxxxxxxxxxxxxxxxx</td><td>9000</td><td>8000</td></tr>…</div></div>
```

Утерянные table/thead не восстанавливаются последующим обычным разбором HTML. Простой sanitizer не может восстановить исходную структуру.

DOMPurify на контрольном вредоносном HTML вернул:

```html
<h2>Текст</h2><img src="https://fixture.example/image.png"><a>bad</a><table><tbody><tr><td>42</td></tr></tbody></table><pre><code>x=1</code></pre>
```

Результат PDF.js:

```json
{
  "version": "6.5.438",
  "pages": 1,
  "title": null,
  "width": 200,
  "height": 200,
  "text": "Hello, world!",
  "brokenRejected": true,
  "rendered": true
}
```

Результат SQL-прототипа:

```json
{
  "postgres": "PostgreSQL 17.12 (Debian 17.12-1.pgdg13+1) on aarch64-unknown-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit",
  "atomic_article_job_counts": "2|2",
  "concurrent_claims": [
    "1",
    "2"
  ],
  "stale_generation_publish_rows": "0",
  "deleted_article_publish_rows": "0",
  "expired_transition_rows": "1",
  "expired_late_publish_rows": "0",
  "pagination": {
    "first": [
      25,
      24,
      23,
      22,
      21,
      20,
      19,
      18,
      17,
      16,
      15,
      14,
      13,
      12,
      11,
      10,
      9,
      8,
      7,
      6
    ],
    "keyset_second": [
      5,
      4,
      3,
      2,
      1
    ],
    "offset_second": [
      6,
      5,
      4,
      3,
      2,
      1
    ],
    "keyset_duplicate": false,
    "offset_duplicate": true
  },
  "owner_scoped_unique_rows": "2",
  "status": "passed"
}
```

## Ограничения

- Ни один прототип не является реализацией фичи. Приложение пока не сохраняет статьи.
- Не исправлены таблицы, не построен полноценный классификатор частичного текста, не проверены произвольные сайты.
- HTTP/browser тестирование шло только на собственных фикстурах. Нет внешнего нагрузочного теста, TLS/DNS-rebinding проверки или подтверждённой production-изоляции.
- PDF проверен на одном простом файле. Нет опытов с паролем, сканом, 20 МиБ, мобильным браузером или Range-выдачей.
- SQL-опыт проверяет условия и конкретную конкуренцию, не аварию готового воркера и не восстановление резервной копии. Для публикации в реализации нужна проверка времени БД в короткой транзакции; используемый в демонстрации now() не заменяет продуманную семантику реального срока.
- Политика идентификаторов попыток и SQL-код здесь демонстрационные; приложение ещё должно связать их с авторизацией, файловыми операциями и API.
- Прототипы используют простую собственную статью. Иллюстрация — минимальный PNG, поэтому проверена независимость хранения байтов, но не полноценное отображение разных форматов и размеров.

## Исходники и закреплённые зависимости

Код приведён для повторения опытов в `docs/tmp/`. Это также позволяет проверить результаты после удаления временного каталога.

<details>
<summary><code>docs/tmp/link-processing/prototype/package.json</code></summary>

```json
{
  "name": "link-processing-research",
  "private": true,
  "type": "module",
  "dependencies": {
    "@mozilla/readability": "0.6.0",
    "dompurify": "3.5.1",
    "jsdom": "31.0.1",
    "pdfjs-dist": "6.5.438",
    "playwright": "1.65.2"
  }
}
```

</details>

<details>
<summary><code>docs/tmp/link-processing/prototype/pnpm-lock.yaml</code></summary>

```yaml
lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    dependencies:
      '@mozilla/readability':
        specifier: 0.6.0
        version: 0.6.0
      dompurify:
        specifier: 3.5.1
        version: 3.5.1
      jsdom:
        specifier: 31.0.1
        version: 31.0.1(@napi-rs/canvas@1.2.1)
      pdfjs-dist:
        specifier: 6.5.438
        version: 6.5.438
      playwright:
        specifier: 1.65.2
        version: 1.65.2

packages:

  '@exodus/bytes@1.16.0':
    resolution: {integrity: sha512-IcpW84uEn3N7ETtNZMlxKhfl6Pec8rUNGOTBtWbK1FKhJxIFAptZyVrvVRVBimAJxJCgc3PxepxkdWWG4DVzfA==}
    engines: {node: ^20.19.0 || ^22.12.0 || >=24.0.0}
    peerDependencies:
      '@noble/hashes': ^1.8.0 || ^2.0.0
    peerDependenciesMeta:
      '@noble/hashes':
        optional: true

  '@mozilla/readability@0.6.0':
    resolution: {integrity: sha512-juG5VWh4qAivzTAeMzvY9xs9HY5rAcr2E4I7tiSSCokRFi7XIZCAu92ZkSTsIj1OPceCifL3cpfteP3pDT9/QQ==}
    engines: {node: '>=14.0.0'}

  '@napi-rs/canvas-android-arm64@1.2.1':
    resolution: {integrity: sha512-CtM+0Xieqc8jMyIm6sPLbnvDut4/BmSAP+HQnbbwPcw3ZG+bY1NhwndtpOzAPcNbIPyWuiShSF99/Ja7vYeXbw==}
    engines: {node: '>= 10'}
    cpu: [arm64]
    os: [android]

  '@napi-rs/canvas-darwin-arm64@1.2.1':
    resolution: {integrity: sha512-DazlaWwTa1xIdROpA8e95ttU4yNedl6brXbqBm+upoQ/1WIpmDu4zwanYp6ftGIbrjMld/OjJK15kFrDPWLoEQ==}
    engines: {node: '>= 10'}
    cpu: [arm64]
    os: [darwin]

  '@napi-rs/canvas-darwin-x64@1.2.1':
    resolution: {integrity: sha512-XU9zFjeRusfeP49/Dk4CNqvMzxOiBtrl6Qoyndp2Wxk0LhJxgiUhhSMGLIripipZZKfKJOo1h/k8FswMVk0PuA==}
    engines: {node: '>= 10'}
    cpu: [x64]
    os: [darwin]

  '@napi-rs/canvas-linux-arm-gnueabihf@1.2.1':
    resolution: {integrity: sha512-24R1MI8ZcWSrqU5rD+hRelWsoExMc4Bo8vRbIIge4f5X97P4pvrPMIMV0e5szSyU9y5aF8gA+CCXwWWRwFthYg==}
    engines: {node: '>= 10'}
    cpu: [arm]
    os: [linux]

  '@napi-rs/canvas-linux-arm64-gnu@1.2.1':
    resolution: {integrity: sha512-2pxxAlQ3wTYxqZnuqXhQbE4sTvLC1/dYkuPpudggCgvQXRb6KYm6K01UAL2kWqpkTqFmy6kHfIjLJ/86vQhOnQ==}
    engines: {node: '>= 10'}
    cpu: [arm64]
    os: [linux]
    libc: [glibc]

  '@napi-rs/canvas-linux-arm64-musl@1.2.1':
    resolution: {integrity: sha512-+Ksk8ilbmbA4oMu+BfOL/WZMeDY0Z40TblthqS8Ssr6K7MFXh9707O1H3uJcVx3H7plXWsDuycGai20FBRO0sg==}
    engines: {node: '>= 10'}
    cpu: [arm64]
    os: [linux]
    libc: [musl]

  '@napi-rs/canvas-linux-riscv64-gnu@1.2.1':
    resolution: {integrity: sha512-B7Y0cljUn/kTmDiSJ7q94axEvQMJLoJZX8FDf8+JdvAkQiUR2tHnDomGIxtHsvXGmzf3UE736YdtvNLEfCDjdg==}
    engines: {node: '>= 10'}
    cpu: [riscv64]
    os: [linux]
    libc: [glibc]

  '@napi-rs/canvas-linux-x64-gnu@1.2.1':
    resolution: {integrity: sha512-1/7y8Yx589PcQE8Xuvc0ZLRwEsjA1FonfV+ZWUS4s+pwI6Aa5i+VHUhAv+pR1692A+mIjuaH5FpH89+CFK0Nng==}
    engines: {node: '>= 10'}
    cpu: [x64]
    os: [linux]
    libc: [glibc]

  '@napi-rs/canvas-linux-x64-musl@1.2.1':
    resolution: {integrity: sha512-fiO90vFdt9Kq3v+sPHSczzbpRi2CTMx6NQdfD31zfJFeouXVR8EeiGyHpXuV5wwE6ui7IQLmVTHq7Uz3V0xq/w==}
    engines: {node: '>= 10'}
    cpu: [x64]
    os: [linux]
    libc: [musl]

  '@napi-rs/canvas-win32-arm64-msvc@1.2.1':
    resolution: {integrity: sha512-COZrzxhGGpWwP+3xMtppDz3J7ycLKsIZfClKxAmJRZFR5sVmiujy+ShnMyzmQtzTzpFInxkzQ35maAxYjR88kA==}
    engines: {node: '>= 10'}
    cpu: [arm64]
    os: [win32]

  '@napi-rs/canvas-win32-x64-msvc@1.2.1':
    resolution: {integrity: sha512-oPzPLrFlox/NAcqVVT8mHaXF0FsQ2XXX3nWy/l5yV/NksxBf9V/nnCes+O5fz+xzzwDNVjL5EOk7+siz5HmfCA==}
    engines: {node: '>= 10'}
    cpu: [x64]
    os: [win32]

  '@napi-rs/canvas@1.2.1':
    resolution: {integrity: sha512-dTFJYKi4eE9Yr9FlLi7hN/Q+15VVmpnA1HrKkTzGQuWiVw5MWBL2reLXAaXUMENmzKxtlqYCtCp1NIeQqx+uEA==}
    engines: {node: '>= 10'}

  '@types/trusted-types@2.0.7':
    resolution: {integrity: sha512-ScaPdn1dQczgbl0QFTeTOmVHFULt394XJgOQNoyVhZ6r2vLnMLJfBPd53SB52T/3G36VI1/g2MZaX0cwDuXsfw==}

  bcp-47-match@2.0.3:
    resolution: {integrity: sha512-JtTezzbAibu8G0R9op9zb3vcWZd9JF6M0xOYGPn0fNCd7wOpRB1mU2mH9T8gaBGbAAyIIVgB2G7xG0GP98zMAQ==}

  bcp-47@2.1.2:
    resolution: {integrity: sha512-wsv86UuNFuPnVieKLyECTT+CP1WSAHeoIg5P3xu2kA9Z+7fVPoKt7dxzSeEhtJel0AI+NW3fIW3KtTKQKUCngg==}

  data-urls@8.0.0:
    resolution: {integrity: sha512-JQUCCK+/CAGbGGx618PlFZMXH81Jtj7t73CHv9dd/zVWvxgGT2zLFRjnKb+Ng46GIwcy+f7f88qd4duqllK+WQ==}
    engines: {node: ^22.14.0 || >=24.0.0}

  decimal.js@10.6.0:
    resolution: {integrity: sha512-YpgQiITW3JXGntzdUmyUR1V812Hn8T1YVXhCu+wO3OpS4eU9l4YdD3qjyiKdV6mvV29zapkMeD390UVEf2lkUg==}

  dompurify@3.5.1:
    resolution: {integrity: sha512-9fRTM0QJhaSDzR2y4Ym59AW3J3wvNIsQrFQmDilCsExEA/Daks2t5UXh75tE38PB7v8S2/3+JP1UT89Zo9YvEg==}

  entities@9.0.0:
    resolution: {integrity: sha512-oJFNDJg3kTPwAD1cNn2+WmUq4wFoo09npc3Ydf1D7ED4smRiWrsKnaLxykrTWgyGEcusc87P5dxlAleol9kpkg==}
    engines: {node: '>=20.19.0'}

  html-encoding-sniffer@7.0.0:
    resolution: {integrity: sha512-UikN5yr7xsCDAq87Or5or0PAlD3HJJOKVzM05az588WnpDJ4Ux7a2A53Qi6gofGg2/EtvF/H4hCi/TXfCW4Y6w==}
    engines: {node: ^22.13.0 || >=24.0.0}

  is-alphabetical@2.0.1:
    resolution: {integrity: sha512-FWyyY60MeTNyeSRpkM2Iry0G9hpr7/9kD40mD/cGQEuilcZYS4okz8SN2Q6rLCJ8gbCt6fN+rC+6tMGS99LaxQ==}

  is-alphanumerical@2.0.1:
    resolution: {integrity: sha512-hmbYhX/9MUMF5uh7tOXyK/n0ZvWpad5caBA17GsC6vyuCqaWliRG5K1qS9inmUhEMaOBIW7/whAnSwveW/LtZw==}

  is-decimal@2.0.1:
    resolution: {integrity: sha512-AAB9hiomQs5DXWcRB1rqsxGUstbRroFOPPVAomNk/3XHR5JyEZChOyTWe2oayKnsSsr/kcGqF+z6yuH6HHpN0A==}

  is-potential-custom-element-name@1.0.1:
    resolution: {integrity: sha512-bCYeRA2rVibKZd+s2625gGnGF/t7DSqDs4dP7CrLA1m7jKWz6pps0LpYLJN8Q64HtmPKJ1hrN3nzPNKFEKOUiQ==}

  jsdom@31.0.1:
    resolution: {integrity: sha512-CbhJL8ZQg3eKswxSZth4QO9tW0jPIhmR0vtSXQSbKSfWbwIT6hoRc17wdHIVTQ43KI0mdV5iTJr3281IDgVZ5g==}
    engines: {node: ^22.22.2 || ^24.15.0 || >=26.0.0}
    peerDependencies:
      '@napi-rs/canvas': ^1.0.13
    peerDependenciesMeta:
      '@napi-rs/canvas':
        optional: true

  lru-cache@11.5.4:
    resolution: {integrity: sha512-B8nJCTi8JuSaDBg0tBdnImV6j5O2CXaqKfdj24ZTCFbyivN8KZ2Z+RL3aHjwJAfLutD9cNnObG4SIgW4gMufiw==}
    engines: {node: 20 || >=22}

  parse5-parser-stream@8.1.1:
    resolution: {integrity: sha512-hMcVbbUJcQmP8rURWUdYrT1flRiBiBVjq/RYGguJpDUgIXSqdYKlE0CxthmdMWoSlBAuL5bUBa73g0pttSy7Hw==}

  parse5@8.1.1:
    resolution: {integrity: sha512-EcR/6WDcU7b2N3vQSxKALCk9lXGtUMQxXio008OEMBE0kavu/7JLfBEeFPzi43nMqVDSbEn3QCK+BMCc9zO//w==}

  pdfjs-dist@6.5.438:
    resolution: {integrity: sha512-vg8Pw1x+AFKy4AMDvhuWl5cOYV8d698UoEANoFFhc79hqXDnZQqnOXoxw3HG907WHOg1JYOvLhP756boddFxpA==}
    engines: {node: '>=22.13.0 || >=24'}

  playwright-core@1.65.2:
    resolution: {integrity: sha512-aHu9F46Mx5ha9iiB+VLZMUUtex3PBw4am9MHptc0IXaJhz++6YXsH96eEyThwCwMkIUiB8TdZcwXqnb3xKDzmA==}
    engines: {node: '>=20'}
    hasBin: true

  playwright@1.65.2:
    resolution: {integrity: sha512-Bfg9lfUnqknFzjWrvz2GMckl656TWYwDHiR+T8MQK1V+Sp1D+ODuxpcsnMQ31BYH+LBiKs6kXRMInesqO8F41w==}
    engines: {node: '>=20'}
    hasBin: true

  punycode@2.3.1:
    resolution: {integrity: sha512-vYt7UD1U9Wg6138shLtLOvdAu+8DsC/ilFtEVHcH+wydcSpNE20AfSOduf6MkRFahL5FY7X1oU7nKVZFtfq8Fg==}
    engines: {node: '>=6'}

  saxes@6.0.0:
    resolution: {integrity: sha512-xAg7SOnEhrm5zI3puOOKyy1OMcMlIJZYNJY7xLBwSze0UjhPLnWfj2GF2EpT0jmzaJKIWKHLsaSSajf35bcYnA==}
    engines: {node: '>=v12.22.7'}

  tldts-core@7.6.6:
    resolution: {integrity: sha512-WcgEuYSUY9eVtmGxUBFaKiTsjagUcZnyJJQMcP8db+s4jVItviIr6xScEoXHYrncORvePkWp+1r2jINTAJ/v4g==}

  tldts@7.6.6:
    resolution: {integrity: sha512-adv1gIMp9hXM1LDU2qSVPNvU40sORbc3GFqxN8cyc/dIqEIyOyCrdUu/rTRtnajqbIJtOHcq7To5roZvMymKxw==}
    hasBin: true

  tough-cookie@6.1.0:
    resolution: {integrity: sha512-FTxc8u8Kl2tz0Lat1u8ksvcy8bwHRyEMawwTWybo51JqaC6O7SvfuhAKg+Ld6VqyIe2QRJBzY9HA7y2WyFRT2w==}
    engines: {node: '>=16'}

  tr46@7.0.0:
    resolution: {integrity: sha512-BcDSDW+SIGWVOns1Zm6Yg91q9AEj7eaID0QDY9oIqJD1A8dscNwMcl9Sms2DeuWCNov1X0/oXanHGYQBSLwZsg==}
    engines: {node: ^22.14.0 || >=24.0.0}

  undici@8.14.1:
    resolution: {integrity: sha512-mZ8eZekRw1Cv94xAigmXNwZJqvLz8VSt4w61TYkf61twqjTMog818vNzOIbnnuUeyWE5VrKQHG3607WVwRHEGQ==}
    engines: {node: '>=22.19.0'}

  w3c-xmlserializer@6.0.0:
    resolution: {integrity: sha512-4Nsy8K5Tr6SPDH9jhKJOHf7ChDrc1zufZTVSF7x72hwuEXBqxqk9G6cK+K2NRUtB3iELRJqjXb4JPDMBjMTl2Q==}
    engines: {node: ^22.22.2 || ^24.15.0 || >=26.0.0}

  webidl-conversions@8.0.1:
    resolution: {integrity: sha512-BMhLD/Sw+GbJC21C/UgyaZX41nPt8bUTg+jWyDeg7e7YN4xOM05YPSIXceACnXVtqyEw/LMClUQMtMZ+PGGpqQ==}
    engines: {node: '>=20'}

  whatwg-mimetype@5.0.0:
    resolution: {integrity: sha512-sXcNcHOC51uPGF0P/D4NVtrkjSU2fNsm9iog4ZvZJsL3rjoDAzXZhkm2MWt1y+PUdggKAYVoMAIYcs78wJ51Cw==}
    engines: {node: '>=20'}

  whatwg-url@17.3.1:
    resolution: {integrity: sha512-PjZzw+QY5MEyuQkR+i/QYIEUk7/27xBTibgmox/azhKrvn/UzcZrIIE3JvLl7KHCD3LmIvUmkbvdLlSbyLRbLw==}
    engines: {node: ^22.14.0 || >=24.0.0}

  xml-name-validator@5.0.0:
    resolution: {integrity: sha512-EvGK8EJ3DhaHfbRlETOWAS5pO9MZITeauHKJyb8wyajUfQUenkIg2MvLDTZ4T/TgIcm3HU0TFBgWWboAZ30UHg==}
    engines: {node: '>=18'}

  xmlchars@2.2.0:
    resolution: {integrity: sha512-JZnDKK8B0RCDw84FNdDAIpZK+JuJw+s7Lz8nksI7SIuU3UXJJslUthsi+uWBUYOwPFwW7W7PRLRfUKpxjtjFCw==}

snapshots:

  '@exodus/bytes@1.16.0': {}

  '@mozilla/readability@0.6.0': {}

  '@napi-rs/canvas-android-arm64@1.2.1':
    optional: true

  '@napi-rs/canvas-darwin-arm64@1.2.1':
    optional: true

  '@napi-rs/canvas-darwin-x64@1.2.1':
    optional: true

  '@napi-rs/canvas-linux-arm-gnueabihf@1.2.1':
    optional: true

  '@napi-rs/canvas-linux-arm64-gnu@1.2.1':
    optional: true

  '@napi-rs/canvas-linux-arm64-musl@1.2.1':
    optional: true

  '@napi-rs/canvas-linux-riscv64-gnu@1.2.1':
    optional: true

  '@napi-rs/canvas-linux-x64-gnu@1.2.1':
    optional: true

  '@napi-rs/canvas-linux-x64-musl@1.2.1':
    optional: true

  '@napi-rs/canvas-win32-arm64-msvc@1.2.1':
    optional: true

  '@napi-rs/canvas-win32-x64-msvc@1.2.1':
    optional: true

  '@napi-rs/canvas@1.2.1':
    optionalDependencies:
      '@napi-rs/canvas-android-arm64': 1.2.1
      '@napi-rs/canvas-darwin-arm64': 1.2.1
      '@napi-rs/canvas-darwin-x64': 1.2.1
      '@napi-rs/canvas-linux-arm-gnueabihf': 1.2.1
      '@napi-rs/canvas-linux-arm64-gnu': 1.2.1
      '@napi-rs/canvas-linux-arm64-musl': 1.2.1
      '@napi-rs/canvas-linux-riscv64-gnu': 1.2.1
      '@napi-rs/canvas-linux-x64-gnu': 1.2.1
      '@napi-rs/canvas-linux-x64-musl': 1.2.1
      '@napi-rs/canvas-win32-arm64-msvc': 1.2.1
      '@napi-rs/canvas-win32-x64-msvc': 1.2.1
    optional: true

  '@types/trusted-types@2.0.7':
    optional: true

  bcp-47-match@2.0.3: {}

  bcp-47@2.1.2:
    dependencies:
      is-alphabetical: 2.0.1
      is-alphanumerical: 2.0.1
      is-decimal: 2.0.1

  data-urls@8.0.0:
    dependencies:
      whatwg-mimetype: 5.0.0
      whatwg-url: 17.3.1
    transitivePeerDependencies:
      - '@noble/hashes'

  decimal.js@10.6.0: {}

  dompurify@3.5.1:
    optionalDependencies:
      '@types/trusted-types': 2.0.7

  entities@9.0.0: {}

  html-encoding-sniffer@7.0.0:
    dependencies:
      '@exodus/bytes': 1.16.0
    transitivePeerDependencies:
      - '@noble/hashes'

  is-alphabetical@2.0.1: {}

  is-alphanumerical@2.0.1:
    dependencies:
      is-alphabetical: 2.0.1
      is-decimal: 2.0.1

  is-decimal@2.0.1: {}

  is-potential-custom-element-name@1.0.1: {}

  jsdom@31.0.1(@napi-rs/canvas@1.2.1):
    dependencies:
      '@exodus/bytes': 1.16.0
      bcp-47: 2.1.2
      bcp-47-match: 2.0.3
      data-urls: 8.0.0
      decimal.js: 10.6.0
      html-encoding-sniffer: 7.0.0
      is-potential-custom-element-name: 1.0.1
      lru-cache: 11.5.4
      parse5: 8.1.1
      parse5-parser-stream: 8.1.1
      saxes: 6.0.0
      tough-cookie: 6.1.0
      undici: 8.14.1
      w3c-xmlserializer: 6.0.0
      webidl-conversions: 8.0.1
      whatwg-mimetype: 5.0.0
      whatwg-url: 17.3.1
      xml-name-validator: 5.0.0
    optionalDependencies:
      '@napi-rs/canvas': 1.2.1
    transitivePeerDependencies:
      - '@noble/hashes'

  lru-cache@11.5.4: {}

  parse5-parser-stream@8.1.1:
    dependencies:
      parse5: 8.1.1

  parse5@8.1.1:
    dependencies:
      entities: 9.0.0

  pdfjs-dist@6.5.438:
    optionalDependencies:
      '@napi-rs/canvas': 1.2.1

  playwright-core@1.65.2: {}

  playwright@1.65.2:
    dependencies:
      playwright-core: 1.65.2

  punycode@2.3.1: {}

  saxes@6.0.0:
    dependencies:
      xmlchars: 2.2.0

  tldts-core@7.6.6: {}

  tldts@7.6.6:
    dependencies:
      tldts-core: 7.6.6

  tough-cookie@6.1.0:
    dependencies:
      tldts: 7.6.6

  tr46@7.0.0:
    dependencies:
      punycode: 2.3.1

  undici@8.14.1: {}

  w3c-xmlserializer@6.0.0:
    dependencies:
      xml-name-validator: 5.0.0

  webidl-conversions@8.0.1: {}

  whatwg-mimetype@5.0.0: {}

  whatwg-url@17.3.1:
    dependencies:
      '@exodus/bytes': 1.16.0
      tr46: 7.0.0
      webidl-conversions: 8.0.1
    transitivePeerDependencies:
      - '@noble/hashes'

  xml-name-validator@5.0.0: {}

  xmlchars@2.2.0: {}
```

</details>

<details>
<summary><code>docs/tmp/link-processing/prototype/probe.mjs</code></summary>

```javascript
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';
import createDOMPurify from 'dompurify';
import { chromium } from 'playwright';

const root = path.dirname(fileURLToPath(import.meta.url));
const findings = { node: process.version, checks: [], timings: {}, limitations: [] };
const check = (name, value, detail = '') => findings.checks.push({ name, pass: Boolean(value), detail });
const paragraph = 'Исследовательская статья объясняет, как сохранять материалы для чтения. Текст содержит подробное описание процесса, ограничения и примеры, чтобы проверить извлечение содержимого без посторонних элементов. '.repeat(5);
const article = `<article><h1>Проверочная статья</h1><p>${paragraph}</p><h2>Подзаголовок</h2><p>${paragraph}</p><ul><li>ПЕРВЫЙ_ПУНКТ</li><li>ВТОРОЙ_ПУНКТ</li></ul><blockquote>ЦИТАТА_СТАТЬИ</blockquote><pre><code>const sample = 42;</code></pre><table><caption>Таблица</caption><thead><tr><th>Название</th><th>Число</th></tr></thead><tbody><tr><td>Показатель</td><td>42</td></tr></tbody></table><figure><img src="/image.png" alt="Проверочная иллюстрация"><figcaption>ПОДПИСЬ_ИЛЛЮСТРАЦИИ</figcaption></figure><p>${paragraph}</p><p><a href="/relative">ССЫЛКА_СТАТЬИ</a></p></article>`;
const full = `<!doctype html><html lang="ru"><head><title>Проверочная статья — сайт</title></head><body><nav>МЕНЮ_САЙТА</nav><div class="advertisement">РЕКЛАМА_САЙТА</div>${article}<div id="comments"><p>КОММЕНТАРИЙ_САЙТА</p></div></body></html>`;
const parse = (html, url = 'https://fixture.example/articles/one') => {
  const dom = new JSDOM(html, { url });
  try { return new Readability(dom.window.document).parse(); }
  finally { dom.window.close(); }
};

const start = performance.now();
const parsed = parse(full);
findings.timings.static_parse_ms = Math.round(performance.now() - start);
assert(parsed);
await fs.writeFile(path.join(root, 'fixture.html'), full);
await fs.writeFile(path.join(root, 'extracted.html'), parsed.content);
check('title', parsed.title.includes('Проверочная статья'), parsed.title);
for (const tag of ['h2', 'ul', 'blockquote', 'pre', 'code', 'table', 'figure', 'figcaption', 'img'])
  check(`preserves_${tag}`, new JSDOM(parsed.content).window.document.querySelector(tag) !== null);
for (const marker of ['МЕНЮ_САЙТА', 'РЕКЛАМА_САЙТА', 'КОММЕНТАРИЙ_САЙТА'])
  check(`removes_${marker}`, !parsed.content.includes(marker));
check('relative_image_absolute', parsed.content.includes('https://fixture.example/image.png'));

const teaser = parse('<html><head><title>Закрытая статья</title></head><body><article><h1>Закрытая статья</h1><p>Доступен только анонс. ' + paragraph.slice(0, 100) + '</p><p>Оформите подписку, чтобы прочитать статью целиком.</p></article></body></html>');
check('teaser_returns_article_object', teaser !== null, 'Наличие объекта не доказывает полноту; это наблюдение, не критерий успеха продукта.');
findings.teaser = { length: teaser?.length, hasCompletenessField: teaser ? Object.hasOwn(teaser, 'complete') : false };
for (const length of [24, 25]) {
  const rows = Array.from({ length: 3 }, (_, i) => `<tr><td>${'x'.repeat(length)}</td><td>${9000-i}</td><td>${8000-i}</td></tr>`).join('');
  const result = parse(`<html><head><title>S</title></head><body><h1>S</h1><table><thead><tr><th>D</th><th>A</th><th>B</th></tr></thead><tbody>${rows}</tbody></table></body></html>`);
  const table = new JSDOM(result?.content ?? '').window.document.querySelector('table');
  check(`issue_1048_table_cell_${length}`, Boolean(table), result?.content.slice(0, 180));
}

const window = new JSDOM('').window;
const purify = createDOMPurify(window);
const dirty = '<h2>Текст</h2><script>alert(1)</script><img src="https://fixture.example/image.png" onerror="alert(2)"><a href="javascript:alert(3)">bad</a><iframe src="https://evil.invalid"></iframe><svg onload="alert(4)"></svg><table><tr><td>42</td></tr></table><pre><code>x=1</code></pre>';
const policy = { ALLOWED_TAGS: ['div','p','h1','h2','h3','h4','h5','h6','ul','ol','li','blockquote','pre','code','strong','em','b','i','a','table','thead','tbody','tfoot','tr','th','td','caption','figure','figcaption','img','br','hr','span','sup','sub'], ALLOWED_ATTR: ['href','src','alt','title','width','height','colspan','rowspan'], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false };
const clean = purify.sanitize(dirty, policy);
check('sanitize_sample_attacks', !/<script|onerror|javascript:|<iframe|<svg/.test(clean), clean);
check('sanitize_keeps_table_code_image', /<table/.test(clean) && /<code/.test(clean) && /<img/.test(clean));
window.close();

if (process.env.STATIC_ONLY === '1') {
  await fs.writeFile(path.join(root,'supported-runtime-results.json'),JSON.stringify(findings,null,2));
  console.log(JSON.stringify(findings,null,2));
  process.exit(0);
}

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6VnQAAAAASUVORK5CYII=', 'base64');
const server = http.createServer((req, res) => {
  if (req.url === '/image.png') { res.setHeader('content-type', 'image/png'); return res.end(image); }
  if (req.url === '/dynamic') {
    res.setHeader('content-type','text/html; charset=utf-8');
    return res.end(`<html><head><title>Динамическая статья</title></head><body><main id="root"></main><script>setTimeout(()=>{ document.querySelector('#root').innerHTML=${JSON.stringify(article)}; },400);</script></body></html>`);
  }
  if (req.url === '/article') { res.setHeader('content-type','text/html; charset=utf-8'); return res.end(full); }
  res.writeHead(404); res.end();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
let archive;
try {
  const launched = performance.now();
  browser = await chromium.launch({ headless: true });
  findings.timings.browser_launch_ms = Math.round(performance.now() - launched);
  findings.chromium = browser.version();
  const context = await browser.newContext({ serviceWorkers: 'block' });
  // Only this fixture origin is allowed. This is a test boundary, not a production SSRF policy.
  await context.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
  const page = await context.newPage();
  const dynamicStart = performance.now();
  const raw = await (await fetch(base + '/dynamic')).text();
  const rawArticle = parse(raw, base + '/dynamic');
  check('raw_dynamic_has_no_article', !rawArticle || !rawArticle.textContent.includes('Исследовательская статья'));
  await page.goto(base + '/dynamic', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (document.querySelector('article')?.textContent.length ?? 0) > 500, { }, { timeout: 5000 });
  const rendered = parse(await page.content(), page.url());
  check('rendered_dynamic_extracts', rendered?.textContent.includes('Исследовательская статья'));
  findings.timings.dynamic_navigation_wait_extract_ms = Math.round(performance.now() - dynamicStart);

  const saved = parse(full, base + '/article');
  const savedDOM = new JSDOM(purify.sanitize(saved.content, policy));
  await fs.mkdir(path.join(root,'snapshot','assets'), { recursive: true });
  let savedImages = 0;
  for (const img of savedDOM.window.document.querySelectorAll('img[src]')) {
    const bytes = Buffer.from(await (await fetch(img.src)).arrayBuffer());
    await fs.writeFile(path.join(root,'snapshot','assets',`${savedImages}.png`), bytes);
    img.src = `/assets/${savedImages++}.png`;
  }
  const snapshot = savedDOM.window.document.body.innerHTML;
  await fs.writeFile(path.join(root,'snapshot','index.html'), snapshot);
  savedDOM.window.close();
  await new Promise(resolve => server.close(resolve));
  server.closeAllConnections();
  archive = http.createServer(async (req,res) => {
    if (req.url === '/assets/0.png') { res.setHeader('content-type','image/png'); return res.end(await fs.readFile(path.join(root,'snapshot','assets','0.png'))); }
    res.setHeader('content-type','text/html; charset=utf-8'); res.end(snapshot);
  });
  await new Promise(resolve => archive.listen(0,'127.0.0.1',resolve));
  const archiveBase = `http://127.0.0.1:${archive.address().port}`;
  const stored = await (await fetch(archiveBase)).text();
  const storedImage = await fetch(archiveBase + '/assets/0.png');
  check('copy_available_source_stopped', stored.includes('Исследовательская статья') && storedImage.ok && savedImages === 1);
  await context.close();
} catch (error) {
  findings.browser_error = error.stack;
} finally {
  await browser?.close();
  server.closeAllConnections(); server.close();
  archive?.closeAllConnections(); archive?.close();
  await fs.writeFile(path.join(root,'results.json'), JSON.stringify(findings,null,2));
  console.log(JSON.stringify(findings,null,2));
}
```

</details>

<details>
<summary><code>docs/tmp/link-processing/prototype/pdf-probe.mjs</code></summary>

```javascript
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root=path.dirname(fileURLToPath(import.meta.url));
const pdf=await fs.readFile(path.join(root,'..','evidence','pdf-sample.pdf'));
const build=path.dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/build/pdf.mjs')));
const html=`<html><body><canvas id="page"></canvas><script type="module">
import * as pdfjs from '/pdf.mjs';
pdfjs.GlobalWorkerOptions.workerSrc='/pdf.worker.mjs';
try {
 const pdf=await pdfjs.getDocument({url:'/document.pdf',isEvalSupported:false}).promise;
 const metadata=await pdf.getMetadata();
 const page=await pdf.getPage(1);
 const viewport=page.getViewport({scale:1});
 const canvas=document.querySelector('canvas');canvas.width=viewport.width;canvas.height=viewport.height;
 await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
 const text=(await page.getTextContent()).items.map(x=>x.str).join(' ');
 let brokenRejected=false;
 try {await pdfjs.getDocument({url:'/broken.pdf',isEvalSupported:false}).promise;} catch {brokenRejected=true;}
 window.result={version:pdfjs.version,pages:pdf.numPages,title:metadata.info.Title??null,width:canvas.width,height:canvas.height,text,brokenRejected,rendered:true};
} catch(e) {window.result={error:String(e)};}
</script></body></html>`;
const server=http.createServer(async(req,res)=>{
 if(req.url==='/pdf.mjs'||req.url==='/pdf.worker.mjs'){res.setHeader('content-type','text/javascript');return res.end(await fs.readFile(path.join(build,req.url.slice(1))));}
 if(req.url==='/document.pdf'){res.setHeader('content-type','application/pdf');return res.end(pdf);}
 if(req.url==='/broken.pdf'){res.setHeader('content-type','application/pdf');return res.end('not a PDF');}
 res.setHeader('content-type','text/html');res.end(html);
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base=`http://127.0.0.1:${server.address().port}`;
let browser;
try{
 browser=await chromium.launch({headless:true});
 const context=await browser.newContext({serviceWorkers:'block'});
 await context.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
 const page=await context.newPage();
 await page.goto(base);
 await page.waitForFunction(()=>window.result,{}, {timeout:15000});
 const result=await page.evaluate(()=>window.result);
 await page.screenshot({path:path.join(root,'pdf-render.png')});
 await fs.writeFile(path.join(root,'pdf-results.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify(result,null,2));
}finally{await browser?.close();server.closeAllConnections();server.close();}
```

</details>

<details>
<summary><code>docs/tmp/link-processing/prototype/go/go.mod</code></summary>

```go
module research-prototype

go 1.24.0

require (
	codeberg.org/readeck/go-readability/v2 v2.1.3
	github.com/microcosm-cc/bluemonday v1.0.27
)

require (
	github.com/andybalholm/cascadia v1.3.3 // indirect
	github.com/aymerick/douceur v0.2.0 // indirect
	github.com/go-shiori/dom v0.0.0-20230515143342-73569d674e1c // indirect
	github.com/gogs/chardet v0.0.0-20211120154057-b7413eaefb8f // indirect
	github.com/gorilla/css v1.0.1 // indirect
	github.com/itlightning/dateparse v0.2.1 // indirect
	golang.org/x/net v0.41.0 // indirect
	golang.org/x/text v0.26.0 // indirect
)
```

</details>

<details>
<summary><code>docs/tmp/link-processing/prototype/go/go.sum</code></summary>

```text
codeberg.org/readeck/go-readability/v2 v2.1.3 h1:6SR63+o3nHiZT6Ntq2Px4nNd2eSfrtsDpdM4uL3id9c=
codeberg.org/readeck/go-readability/v2 v2.1.3/go.mod h1:Ut31sW4osSrJPR3T8eQslMh4+jbwimXqn0w0ReCT+PU=
github.com/andybalholm/cascadia v1.3.3 h1:AG2YHrzJIm4BZ19iwJ/DAua6Btl3IwJX+VI4kktS1LM=
github.com/andybalholm/cascadia v1.3.3/go.mod h1:xNd9bqTn98Ln4DwST8/nG+H0yuB8Hmgu1YHNnWw0GeA=
github.com/aymerick/douceur v0.2.0 h1:Mv+mAeH1Q+n9Fr+oyamOlAkUNPWPlA8PPGR0QAaYuPk=
github.com/aymerick/douceur v0.2.0/go.mod h1:wlT5vV2O3h55X9m7iVYN0TBM0NH/MmbLnd30/FjWUq4=
github.com/davecgh/go-spew v1.1.1 h1:vj9j/u1bqnvCEfJOwUhtlOARqs3+rkHYY13jYWTU97c=
github.com/davecgh/go-spew v1.1.1/go.mod h1:J7Y8YcW2NihsgmVo/mv3lAwl/skON4iLHjSsI+c5H38=
github.com/go-shiori/dom v0.0.0-20230515143342-73569d674e1c h1:wpkoddUomPfHiOziHZixGO5ZBS73cKqVzZipfrLmO1w=
github.com/go-shiori/dom v0.0.0-20230515143342-73569d674e1c/go.mod h1:oVDCh3qjJMLVUSILBRwrm+Bc6RNXGZYtoh9xdvf1ffM=
github.com/gogs/chardet v0.0.0-20211120154057-b7413eaefb8f h1:3BSP1Tbs2djlpprl7wCLuiqMaUh5SJkkzI2gDs+FgLs=
github.com/gogs/chardet v0.0.0-20211120154057-b7413eaefb8f/go.mod h1:Pcatq5tYkCW2Q6yrR2VRHlbHpZ/R4/7qyL1TCF7vl14=
github.com/google/go-cmp v0.6.0/go.mod h1:17dUlkBOakJ0+DkrSSNjCkIjxS6bF9zb3elmeNGIjoY=
github.com/gorilla/css v1.0.1 h1:ntNaBIghp6JmvWnxbZKANoLyuXTPZ4cAMlo6RyhlbO8=
github.com/gorilla/css v1.0.1/go.mod h1:BvnYkspnSzMmwRK+b8/xgNPLiIuNZr6vbZBTPQ2A3b0=
github.com/itlightning/dateparse v0.2.1 h1:AB0NJTyI0HYcerEUMovKZOiQVBg1mBPxgAnWQwzLP6g=
github.com/itlightning/dateparse v0.2.1/go.mod h1:xHlmL8lT0L9JIBlaKotRwsoDYpKJskXpiU9ZwbbSkNA=
github.com/microcosm-cc/bluemonday v1.0.27 h1:MpEUotklkwCSLeH+Qdx1VJgNqLlpY2KXwXFM08ygZfk=
github.com/microcosm-cc/bluemonday v1.0.27/go.mod h1:jFi9vgW+H7c3V0lb6nR74Ib/DIB5OBs92Dimizgw2cA=
github.com/pmezard/go-difflib v1.0.0 h1:4DBwDE0NGyQoBHbLQYPwSUPoCMWR5BEzIk/f1lZbAQM=
github.com/pmezard/go-difflib v1.0.0/go.mod h1:iKH77koFhYxTK1pcRnkKkqfTogsbg7gZNVY4sRDYZ/4=
github.com/sergi/go-diff v1.4.0 h1:n/SP9D5ad1fORl+llWyN+D6qoUETXNZARKjyY2/KVCw=
github.com/sergi/go-diff v1.4.0/go.mod h1:A0bzQcvG0E7Rwjx0REVgAGH58e96+X0MeOfepqsbeW4=
github.com/stretchr/testify v1.10.0 h1:Xv5erBjTwe/5IxqUQTdXv5kgmIvbHo3QQyRwhJsOfJA=
github.com/stretchr/testify v1.10.0/go.mod h1:r2ic/lqez/lEtzL7wO/rwa5dbSLXVDPFyf8C91i36aY=
github.com/yuin/goldmark v1.4.13/go.mod h1:6yULJ656Px+3vBD8DxQVa3kxgyrAnzto9xy5taEt/CY=
golang.org/x/crypto v0.0.0-20190308221718-c2843e01d9a2/go.mod h1:djNgcEr1/C05ACkg1iLfiJU5Ep61QUkGW8qpdssI0+w=
golang.org/x/crypto v0.0.0-20210921155107-089bfa567519/go.mod h1:GvvjBRRGRdwPK5ydBHafDWAxML/pGHZbMvKqRZ5+Abc=
golang.org/x/crypto v0.13.0/go.mod h1:y6Z2r+Rw4iayiXXAIxJIDAJ1zMW4yaTpebo8fPOliYc=
golang.org/x/crypto v0.19.0/go.mod h1:Iy9bg/ha4yyC70EfRS8jz+B6ybOBKMaSxLj6P6oBDfU=
golang.org/x/crypto v0.23.0/go.mod h1:CKFgDieR+mRhux2Lsu27y0fO304Db0wZe70UKqHu0v8=
golang.org/x/crypto v0.31.0/go.mod h1:kDsLvtWBEx7MV9tJOj9bnXsPbxwJQ6csT/x4KIN4Ssk=
golang.org/x/mod v0.6.0-dev.0.20220419223038-86c51ed26bb4/go.mod h1:jJ57K6gSWd91VN4djpZkiMVwK6gcyfeH4XE8wZrZaV4=
golang.org/x/mod v0.8.0/go.mod h1:iBbtSCu2XBx23ZKBPSOrRkjjQPZFPuis4dIYUhu/chs=
golang.org/x/mod v0.12.0/go.mod h1:iBbtSCu2XBx23ZKBPSOrRkjjQPZFPuis4dIYUhu/chs=
golang.org/x/mod v0.15.0/go.mod h1:hTbmBsO62+eylJbnUtE2MGJUyE7QWk4xUqPFrRgJ+7c=
golang.org/x/mod v0.17.0/go.mod h1:hTbmBsO62+eylJbnUtE2MGJUyE7QWk4xUqPFrRgJ+7c=
golang.org/x/net v0.0.0-20190620200207-3b0461eec859/go.mod h1:z5CRVTTTmAJ677TzLLGU+0bjPO0LkuOLi4/5GtJWs/s=
golang.org/x/net v0.0.0-20210226172049-e18ecbb05110/go.mod h1:m0MpNAwzfU5UDzcl9v0D8zg8gWTRqZa9RBIspLL5mdg=
golang.org/x/net v0.0.0-20220722155237-a158d28d115b/go.mod h1:XRhObCWvk6IyKnWLug+ECip1KBveYUHfp+8e9klMJ9c=
golang.org/x/net v0.6.0/go.mod h1:2Tu9+aMcznHK/AK1HMvgo6xiTLG5rD5rZLDS+rp2Bjs=
golang.org/x/net v0.10.0/go.mod h1:0qNGK6F8kojg2nk9dLZ2mShWaEBan6FAoqfSigmmuDg=
golang.org/x/net v0.15.0/go.mod h1:idbUs1IY1+zTqbi8yxTbhexhEEk5ur9LInksu6HrEpk=
golang.org/x/net v0.21.0/go.mod h1:bIjVDfnllIU7BJ2DNgfnXvpSvtn8VRwhlsaeUTyUS44=
golang.org/x/net v0.25.0/go.mod h1:JkAGAh7GEvH74S6FOH42FLoXpXbE/aqXSrIQjXgsiwM=
golang.org/x/net v0.33.0/go.mod h1:HXLR5J+9DxmrqMwG9qjGCxZ+zKXxBru04zlTvWlWuN4=
golang.org/x/net v0.41.0 h1:vBTly1HeNPEn3wtREYfy4GZ/NECgw2Cnl+nK6Nz3uvw=
golang.org/x/net v0.41.0/go.mod h1:B/K4NNqkfmg07DQYrbwvSluqCJOOXwUjeb/5lOisjbA=
golang.org/x/sync v0.0.0-20190423024810-112230192c58/go.mod h1:RxMgew5VJxzue5/jJTE5uejpjVlOe/izrB70Jof72aM=
golang.org/x/sync v0.0.0-20220722155255-886fb9371eb4/go.mod h1:RxMgew5VJxzue5/jJTE5uejpjVlOe/izrB70Jof72aM=
golang.org/x/sync v0.1.0/go.mod h1:RxMgew5VJxzue5/jJTE5uejpjVlOe/izrB70Jof72aM=
golang.org/x/sync v0.3.0/go.mod h1:FU7BRWz2tNW+3quACPkgCx/L+uEAv1htQ0V83Z9Rj+Y=
golang.org/x/sync v0.6.0/go.mod h1:Czt+wKu1gCyEFDUtn0jG5QVvpJ6rzVqr5aXyt9drQfk=
golang.org/x/sync v0.7.0/go.mod h1:Czt+wKu1gCyEFDUtn0jG5QVvpJ6rzVqr5aXyt9drQfk=
golang.org/x/sync v0.10.0/go.mod h1:Czt+wKu1gCyEFDUtn0jG5QVvpJ6rzVqr5aXyt9drQfk=
golang.org/x/sys v0.0.0-20190215142949-d0b11bdaac8a/go.mod h1:STP8DvDyc/dI5b8T5hshtkjS+E42TnysNCUPdjciGhY=
golang.org/x/sys v0.0.0-20201119102817-f84b799fce68/go.mod h1:h1NjWce9XRLGQEsW7wpKNCjG9DtNlClVuFLEZdDNbEs=
golang.org/x/sys v0.0.0-20210615035016-665e8c7367d1/go.mod h1:oPkhp1MJrh7nUepCBck5+mAzfO9JrbApNNgaTdGDITg=
golang.org/x/sys v0.0.0-20220520151302-bc2c85ada10a/go.mod h1:oPkhp1MJrh7nUepCBck5+mAzfO9JrbApNNgaTdGDITg=
golang.org/x/sys v0.0.0-20220722155257-8c9f86f7a55f/go.mod h1:oPkhp1MJrh7nUepCBck5+mAzfO9JrbApNNgaTdGDITg=
golang.org/x/sys v0.5.0/go.mod h1:oPkhp1MJrh7nUepCBck5+mAzfO9JrbApNNgaTdGDITg=
golang.org/x/sys v0.8.0/go.mod h1:oPkhp1MJrh7nUepCBck5+mAzfO9JrbApNNgaTdGDITg=
golang.org/x/sys v0.12.0/go.mod h1:oPkhp1MJrh7nUepCBck5+mAzfO9JrbApNNgaTdGDITg=
golang.org/x/sys v0.17.0/go.mod h1:/VUhepiaJMQUp4+oa/7Zr1D23ma6VTLIYjOOTFZPUcA=
golang.org/x/sys v0.20.0/go.mod h1:/VUhepiaJMQUp4+oa/7Zr1D23ma6VTLIYjOOTFZPUcA=
golang.org/x/sys v0.28.0/go.mod h1:/VUhepiaJMQUp4+oa/7Zr1D23ma6VTLIYjOOTFZPUcA=
golang.org/x/telemetry v0.0.0-20240228155512-f48c80bd79b2/go.mod h1:TeRTkGYfJXctD9OcfyVLyj2J3IxLnKwHJR8f4D8a3YE=
golang.org/x/term v0.0.0-20201126162022-7de9c90e9dd1/go.mod h1:bj7SfCRtBDWHUb9snDiAeCFNEtKQo2Wmx5Cou7ajbmo=
golang.org/x/term v0.0.0-20210927222741-03fcf44c2211/go.mod h1:jbD1KX2456YbFQfuXm/mYQcufACuNUgVhRMnK/tPxf8=
golang.org/x/term v0.5.0/go.mod h1:jMB1sMXY+tzblOD4FWmEbocvup2/aLOaQEp7JmGp78k=
golang.org/x/term v0.8.0/go.mod h1:xPskH00ivmX89bAKVGSKKtLOWNx2+17Eiy94tnKShWo=
golang.org/x/term v0.12.0/go.mod h1:owVbMEjm3cBLCHdkQu9b1opXd4ETQWc3BhuQGKgXgvU=
golang.org/x/term v0.17.0/go.mod h1:lLRBjIVuehSbZlaOtGMbcMncT+aqLLLmKrsjNrUguwk=
golang.org/x/term v0.20.0/go.mod h1:8UkIAJTvZgivsXaD6/pH6U9ecQzZ45awqEOzuCvwpFY=
golang.org/x/term v0.27.0/go.mod h1:iMsnZpn0cago0GOrHO2+Y7u7JPn5AylBrcoWkElMTSM=
golang.org/x/text v0.3.0/go.mod h1:NqM8EUOU14njkJ3fqMW+pc6Ldnwhi/IjpwHt7yyuwOQ=
golang.org/x/text v0.3.3/go.mod h1:5Zoc/QRtKVWzQhOtBMvqHzDpF6irO9z98xDceosuGiQ=
golang.org/x/text v0.3.7/go.mod h1:u+2+/6zg+i71rQMx5EYifcz6MCKuco9NR6JIITiCfzQ=
golang.org/x/text v0.7.0/go.mod h1:mrYo+phRRbMaCq/xk9113O4dZlRixOauAjOtrjsXDZ8=
golang.org/x/text v0.9.0/go.mod h1:e1OnstbJyHTd6l/uOt8jFFHp6TRDWZR/bV3emEE/zU8=
golang.org/x/text v0.13.0/go.mod h1:TvPlkZtksWOMsz7fbANvkp4WM8x/WCo/om8BMLbz+aE=
golang.org/x/text v0.14.0/go.mod h1:18ZOQIKpY8NJVqYksKHtTdi31H5itFRjB5/qKTNYzSU=
golang.org/x/text v0.15.0/go.mod h1:18ZOQIKpY8NJVqYksKHtTdi31H5itFRjB5/qKTNYzSU=
golang.org/x/text v0.21.0/go.mod h1:4IBbMaMmOPCJ8SecivzSH54+73PCFmPWxNTLm+vZkEQ=
golang.org/x/text v0.26.0 h1:P42AVeLghgTYr4+xUnTRKDMqpar+PtX7KWuNQL21L8M=
golang.org/x/text v0.26.0/go.mod h1:QK15LZJUUQVJxhz7wXgxSy/CJaTFjd0G+YLonydOVQA=
golang.org/x/tools v0.0.0-20180917221912-90fa682c2a6e/go.mod h1:n7NCudcB/nEzxVGmLbDWY5pfWTLqBcC2KZ6jyYvM4mQ=
golang.org/x/tools v0.0.0-20191119224855-298f0cb1881e/go.mod h1:b+2E5dAYhXwXZwtnZ6UAqBI28+e2cm9otk0dWdXHAEo=
golang.org/x/tools v0.1.12/go.mod h1:hNGJHUnrk76NpqgfD5Aqm5Crs+Hm0VOH/i9J2+nxYbc=
golang.org/x/tools v0.6.0/go.mod h1:Xwgl3UAJ/d3gWutnCtw505GrjyAbvKui8lOU390QaIU=
golang.org/x/tools v0.13.0/go.mod h1:HvlwmtVNQAhOuCjW7xxvovg8wbNq7LwfXh/k7wXUl58=
golang.org/x/tools v0.21.1-0.20240508182429-e35e4ccd0d2d/go.mod h1:aiJjzUbINMkxbQROHiO6hDPo2LHcIPhhQsa9DLh0yGk=
golang.org/x/xerrors v0.0.0-20190717185122-a985d3407aa7/go.mod h1:I/5z698sn9Ka8TeJc9MKroUUfqBBauWjQqLJ2OPfmY0=
gopkg.in/yaml.v3 v3.0.1 h1:fxVm/GzAzEWqLHuvctI91KS9hhNmmWOoWu0XTYJS7CA=
gopkg.in/yaml.v3 v3.0.1/go.mod h1:K4uyk7z7BCEPqu6E+C64Yfv1cQ7kz7rIZviUmN+EgEM=
```

</details>

<details>
<summary><code>docs/tmp/link-processing/prototype/go/main.go</code></summary>

```go
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/netip"
	"net/url"
	"os"
	"strings"
	"time"

	readability "codeberg.org/readeck/go-readability/v2"
	"github.com/microcosm-cc/bluemonday"
)

func extract(input string) (string, string, error) {
	base, _ := url.Parse("https://fixture.example/articles/one")
	a, err := readability.FromReader(strings.NewReader(input), base)
	if err != nil { return "", "", err }
	var output bytes.Buffer
	err = a.RenderHTML(&output)
	return a.Title(), output.String(), err
}

func main() {
	results := map[string]any{"go": "go1.24.2", "readeck": "v2.1.3", "bluemonday": "v1.0.27"}
	input, err := os.ReadFile("../fixture.html")
	if err != nil { panic(err) }
	start := time.Now()
	title, content, err := extract(string(input))
	if err != nil { panic(err) }
	results["static_parse_ms"] = float64(time.Since(start).Microseconds()) / 1000
	results["title"] = title
	features := map[string]bool{}
	for _, tag := range []string{"h2","ul","blockquote","pre","code","table","figure","figcaption","img"} { features[tag] = strings.Contains(content, "<"+tag) }
	results["preserves"] = features
	results["menu_removed"] = !strings.Contains(content,"МЕНЮ_САЙТА")
	results["ads_removed"] = !strings.Contains(content,"РЕКЛАМА_САЙТА")
	results["comments_removed"] = !strings.Contains(content,"КОММЕНТАРИЙ_САЙТА")
	results["image_absolute"] = strings.Contains(content,"https://fixture.example/image.png")
	for _, length := range []int{24,25} {
		var rows strings.Builder
		for i:=0;i<3;i++ { fmt.Fprintf(&rows,"<tr><td>%s</td><td>%d</td><td>%d</td></tr>",strings.Repeat("x",length),9000-i,8000-i) }
		_, out, err := extract("<html><head><title>S</title></head><body><h1>S</h1><table><thead><tr><th>D</th><th>A</th><th>B</th></tr></thead><tbody>"+rows.String()+"</tbody></table></body></html>")
		results[fmt.Sprintf("table_cell_%d",length)] = map[string]any{"table_preserved":strings.Contains(out,"<table"),"error":fmt.Sprint(err),"output":out}
	}
	p := bluemonday.UGCPolicy()
	dirty := `<h2>Text</h2><script>alert(1)</script><img src="https://fixture.example/a.png" onerror="alert(2)"><a href="javascript:alert(3)">bad</a><iframe src="https://evil.invalid"></iframe><svg onload="alert(4)"></svg><table><tr><td>42</td></tr></table><pre><code>x=1</code></pre>`
	safe := p.Sanitize(dirty)
	results["sanitizer_sample_attacks_removed"] = !strings.Contains(safe,"<script") && !strings.Contains(safe,"onerror") && !strings.Contains(safe,"javascript:") && !strings.Contains(safe,"<iframe") && !strings.Contains(safe,"<svg")
	results["sanitizer_output"] = safe
	addresses:=map[string]any{}
	for _,raw:=range []string{"127.0.0.1","10.0.0.1","169.254.169.254","::1","::ffff:127.0.0.1","100.100.100.100","8.8.8.8"} {
		a:=netip.MustParseAddr(raw).Unmap()
		addresses[raw]=map[string]bool{"IsGlobalUnicast":a.IsGlobalUnicast(),"IsPrivate":a.IsPrivate(),"IsLoopback":a.IsLoopback(),"IsLinkLocalUnicast":a.IsLinkLocalUnicast()}
	}
	results["ip_classification_not_production_guard"]=addresses
	encoded,_:=json.MarshalIndent(results,"","  ")
	if err:=os.WriteFile("results.json",encoded,0600);err!=nil {panic(err)}
	fmt.Println(string(encoded))
}
```

</details>

<details>
<summary><code>docs/tmp/link-processing/queue-probe.py</code></summary>

```python
import concurrent.futures
import json
import pathlib
import subprocess
import time

CONTAINER = 'readlater-research-q7'
ROOT = pathlib.Path(__file__).parent

def sql(query):
    result = subprocess.run(['docker','exec','-i',CONTAINER,'psql','-U','postgres','-qAt','-v','ON_ERROR_STOP=1'], input=query, capture_output=True, text=True, check=True)
    return result.stdout.strip()

results = {}
try:
    for _ in range(30):
        ready = subprocess.run(['docker','exec',CONTAINER,'pg_isready','-U','postgres'], capture_output=True)
        if ready.returncode == 0: break
        time.sleep(0.2)
    results['postgres'] = sql('SELECT version();')
    sql('''
    CREATE TABLE articles(id int PRIMARY KEY, generation int NOT NULL, state text NOT NULL, deadline timestamptz NOT NULL);
    CREATE TABLE jobs(id int PRIMARY KEY, article_id int REFERENCES articles(id), generation int, state text);
    BEGIN;
    INSERT INTO articles VALUES (1,1,'processing',now()+interval '3 minutes'),(2,1,'processing',now()+interval '3 minutes');
    INSERT INTO jobs VALUES (1,1,1,'queued'),(2,2,1,'queued');
    COMMIT;
    ''')
    results['atomic_article_job_counts'] = sql('SELECT (SELECT count(*) FROM articles),(SELECT count(*) FROM jobs);')
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(sql, "BEGIN; SELECT id FROM jobs WHERE state='queued' ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1; SELECT pg_sleep(0.7); COMMIT;")
        time.sleep(0.2)
        second = pool.submit(sql, "BEGIN; SELECT id FROM jobs WHERE state='queued' ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1; COMMIT;")
        results['concurrent_claims'] = [first.result().strip(), second.result().strip()]
    sql("UPDATE articles SET generation=2 WHERE id=2;")
    results['stale_generation_publish_rows'] = sql("WITH published AS (UPDATE articles SET state='ready' WHERE id=2 AND generation=1 AND state='processing' AND deadline>now() RETURNING id) SELECT count(*) FROM published;")
    sql('DELETE FROM jobs WHERE article_id=1; DELETE FROM articles WHERE id=1;')
    results['deleted_article_publish_rows'] = sql("WITH published AS (UPDATE articles SET state='ready' WHERE id=1 AND generation=1 AND state='processing' RETURNING id) SELECT count(*) FROM published;")
    sql("INSERT INTO articles VALUES(3,1,'processing',now()-interval '1 second');")
    results['expired_transition_rows'] = sql("WITH expired AS (UPDATE articles SET state='error' WHERE state='processing' AND deadline<=now() RETURNING id) SELECT count(*) FROM expired;")
    results['expired_late_publish_rows'] = sql("WITH published AS (UPDATE articles SET state='ready' WHERE id=3 AND generation=1 AND state='processing' AND deadline>now() RETURNING id) SELECT count(*) FROM published;")
    sql('CREATE TABLE entries(id int PRIMARY KEY, created_at timestamptz NOT NULL); INSERT INTO entries SELECT n, timestamptz \'2026-12-11 00:00:00+00\' FROM generate_series(1,25) n;')
    first_page = list(map(int,sql('SELECT id FROM entries ORDER BY created_at DESC,id DESC LIMIT 20;').splitlines()))
    sql("INSERT INTO entries VALUES (26,'2026-12-11 00:00:00+00');")
    keyset = list(map(int,sql("SELECT id FROM entries WHERE (created_at,id)<('2026-12-11 00:00:00+00',6) ORDER BY created_at DESC,id DESC LIMIT 20;").splitlines()))
    offset = list(map(int,sql('SELECT id FROM entries ORDER BY created_at DESC,id DESC OFFSET 20 LIMIT 20;').splitlines()))
    results['pagination'] = {'first':first_page,'keyset_second':keyset,'offset_second':offset,'keyset_duplicate':bool(set(first_page)&set(keyset)),'offset_duplicate':bool(set(first_page)&set(offset))}
    sql('CREATE TABLE saved(owner_id int, normalized_url text, UNIQUE(owner_id,normalized_url)); INSERT INTO saved VALUES(1,\'https://example.com/a\'); INSERT INTO saved VALUES(1,\'https://example.com/a\') ON CONFLICT DO NOTHING; INSERT INTO saved VALUES(2,\'https://example.com/a\');')
    results['owner_scoped_unique_rows'] = sql('SELECT count(*) FROM saved;')
    assert results['concurrent_claims'] == ['1','2'], results
    assert all(results[k] == '0' for k in ['stale_generation_publish_rows','deleted_article_publish_rows','expired_late_publish_rows']), results
    assert results['expired_transition_rows'] == '1', results
    assert results['pagination']['keyset_duplicate'] is False
    assert results['pagination']['offset_duplicate'] is True
    assert results['owner_scoped_unique_rows'] == '2'
    results['status'] = 'passed'
finally:
    (ROOT/'queue-results.json').write_text(json.dumps(results,indent=2,ensure_ascii=False))
    print(json.dumps(results,indent=2,ensure_ascii=False))
    subprocess.run(['docker','stop','-t','2',CONTAINER],capture_output=True,check=True)
```

</details>

<details>
<summary><code>docs/tmp/link-processing/normalize/probe.go</code></summary>

```go
package main
import("fmt";"encoding/json")
func main(){
inputs:=[]string{"http://EXAMPLE.com/a?utm_source=x#part","https://example.com/a?b=2&a=1","https://example.com/a?a=1&b=2","https://user:password@example.com/a","https://127.0.0.1/a","https://example.com:443/a","example.com/a"}
for _,input:=range inputs{out,err:=Normalize(input);encoded,_:=json.Marshal(map[string]string{"input":input,"output":out,"error":fmt.Sprint(err)});fmt.Println(string(encoded))}
}
```

</details>
