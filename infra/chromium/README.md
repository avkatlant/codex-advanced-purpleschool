# Seccomp для offline Chromium

`seccomp.json` взят из [Playwright v1.65.2](https://github.com/microsoft/playwright/blob/v1.65.2/utils/docker/seccomp_profile.json),
Apache-2.0 (см. LICENSE). Это Docker allowlist с `SCMP_ACT_ERRNO` по умолчанию
и разрешением clone/setns/unshare для sandbox с непривилегированными user
namespaces, как в [рекомендациях Playwright](https://playwright.dev/docs/docker#crawling-and-scraping).
Профиль сохранён в репозитории и не загружается во время запуска.

Два дополнения для glibc в Debian bookworm: `clone3` возвращает ENOSYS (38),
чтобы pthread использовал разрешённый `clone`; `rseq` разрешён для restartable
sequences. Остальные правила upstream сохранены. Эти изменения не отключают
ни контейнерный seccomp, ни дополнительный фильтр renderer Chromium.

Профиль применяется только к `extractor-browser`; исходные extractor и
fetch-egress сохраняют стандартный Docker seccomp. Не добавлять SYS_ADMIN,
privileged, seccomp=unconfined или флаги отключения sandbox для обхода ошибки
запуска. Хост Docker должен разрешать непривилегированные user namespaces;
если его политика их запрещает, контейнерная регрессия должна завершиться
ошибкой. Проверка читает `/proc` реального renderer и отдельно доказывает,
что тот же детектор отклоняет запуск с `--no-sandbox`.
