<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Проверки после изменений фронтенда

В Ralph отдельный визуальный осмотр, UX-аудит, скриншоты и видео из пунктов
1, 2 и 4 не требуются. Их отсутствие не блокирует задачу. Автоматические
Playwright-регрессии из пункта 3 выполняет внешний раннер.

1. Запусти приложение и визуально проверь затронутые страницы в браузере на мобильном, планшетном и десктопном разрешениях, например 390×844, 768×1024 и 1440×900. Проверь также границы изменённых брейкпоинтов и состояния интерфейса, которых касается правка. Убедись по скриншотам, что элементы не перекрываются, текст и кнопки не обрезаются, горизонтальная прокрутка не появилась, а основные действия доступны.
2. После визуальной проверки примени локальный навык `ui-ux-pro-max` к изменённому интерфейсу. Проверь доступность, клавиатурную навигацию и фокус, понятность действий, сообщения об ошибках и обратную связь. Исправь найденные проблемы в рамках задачи, затем повтори затронутые проверки. Укажи результаты UX-проверки при сдаче.
3. Добавь или обнови воспроизводимые регрессионные тесты Playwright в `web/e2e/`. Покрой изменённые пользовательские сценарии, включая основной путь и применимые ошибки и граничные случаи. Перед сдачей запусти `pnpm --dir web test:e2e` из корня проекта.
4. Для каждой новой пользовательской возможности запиши видео фактического прогона её Playwright-тестов. Из корня проекта используй `pnpm --dir web test:e2e:record <имя-файла.spec.ts>`. Проверь, что записи WebM сохранились в `tmp/playwright/recordings/`, и приложи ссылки на них к итогам работы. Скриншоты сохраняй в `tmp/playwright/visual/`. Используй тестовые данные.
