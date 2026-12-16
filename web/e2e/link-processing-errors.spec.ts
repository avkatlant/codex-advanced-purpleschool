import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function account(page: Page) {
  const data = {
    email: `errors-${randomUUID()}@example.com`,
    password: "Errors-Test-Pass",
  };
  expect(
    (await page.request.post("/api/auth/register", { data })).status(),
  ).toBe(201);
  expect((await page.request.post("/api/auth/login", { data })).status()).toBe(
    200,
  );
}

const card = (
  code: string,
  original_url = `https://example.com/${code}?token=private#section`,
) => ({
  id: randomUUID(),
  attempt_no: 1,
  status: "error",
  error_code: code,
  original_url,
  created_at: new Date().toISOString(),
  deadline_at: new Date().toISOString(),
});

test("explains stable processing errors, keeps originals safe and supports keyboard at all viewport sizes", async ({
  page,
}) => {
  await account(page);
  const reasons = [
    ["fetch_failed", "соединение с сайтом прервалось"],
    ["dns_failed", "найти сайт"],
    ["upstream_error", "не смог отдать"],
    ["article_not_found", "Не удалось найти статью"],
    ["unsupported_type", "тип материала"],
    ["html_too_large", "5 МиБ после распаковки"],
    ["timeout", "за 3 минуты"],
    ["processing_failed", "технического сбоя"],
    ["unknown PRIVATE INTERNAL", "технического сбоя"],
    ["blocked_address", "соображений безопасности"],
    ["redirect_limit", "перенаправляет"],
    ["unsupported_structure", "Структура этой статьи"],
    ["dom_too_large", "слишком сложная"],
    ["result_too_large", "слишком большая"],
    ["toString", "технического сбоя"],
    ["access_restricted", "нужен вход или подписка"],
    ["challenge", "подтвердить, что вы не робот"],
  ];
  const items = reasons.map(([code]) =>
    card(code, `https://example.com/${randomUUID()}?token=private#section`),
  );
  await page.route("**/api/materials", (route) =>
    route.fulfill({ json: { items } }),
  );
  await page.goto("/");
  await expect(page.getByRole("article")).toHaveCount(reasons.length);
  for (const [i, [, message]] of reasons.entries()) {
    const article = page.getByRole("article").nth(i);
    await expect(article).toContainText(message);
    if (!["access_restricted", "challenge"].includes(items[i].error_code))
      await expect(article).not.toContainText(/подписк|робот/);
    const original = article.getByRole("link", { name: "Открыть оригинал" });
    await expect(original).toHaveAttribute("href", items[i].original_url);
    await expect(original).toHaveAttribute("target", "_blank");
    await expect(original).toHaveAttribute("rel", "noopener noreferrer");
  }
  await expect(page.getByRole("main")).not.toContainText(
    /PRIVATE|token=private|access_restricted|challenge/,
  );
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({
      width,
      height: width === 390 ? 844 : width === 768 ? 1024 : 900,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `../tmp/playwright/visual/issue-7-errors-${width}.png`,
      fullPage: true,
    });
  }
  const original = page.getByRole("link", { name: "Открыть оригинал" }).first();
  await page.getByRole("button", { name: "Сохранить", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(original).toBeFocused();
  const focusClearance = await original.evaluate((el) => {
    const style = getComputedStyle(el);
    const paragraph = el.previousElementSibling!;
    return (
      el.getBoundingClientRect().top -
      parseFloat(style.outlineWidth) -
      parseFloat(style.outlineOffset) -
      paragraph.getBoundingClientRect().bottom
    );
  });
  expect(focusClearance).toBeGreaterThanOrEqual(0);
  expect(
    await original.evaluate((el) => getComputedStyle(el).outlineStyle),
  ).not.toBe("none");
  await page
    .context()
    .route("https://example.com/**", (route) =>
      route.fulfill({ body: "Original article" }),
    );
  const popupPromise = page.waitForEvent("popup");
  await page.keyboard.press("Enter");
  const popup = await popupPromise;
  await popup.waitForLoadState();
  expect(popup.url()).toBe(items[0].original_url);
  expect(await popup.evaluate(() => window.opener === null)).toBe(true);
  await popup.close();
});

test("never creates original links for unsafe, malformed or credential-bearing URLs", async ({
  page,
}) => {
  await account(page);
  const items = [
    "javascript:alert(1)",
    "data:text/html,test",
    "file:///etc/passwd",
    "invalid",
    "https://user:secret@example.com/",
  ].map((url) => card("processing_failed", url));
  await page.route("**/api/materials", (route) =>
    route.fulfill({ json: { items } }),
  );
  await page.goto("/");
  await expect(page.getByRole("article")).toHaveCount(items.length);
  await expect(
    page.getByRole("link", { name: "Открыть оригинал" }),
  ).toHaveCount(0);
  await expect(page.getByRole("main")).not.toContainText(
    /secret|passwd|javascript/,
  );
});

test("application polling failure does not invent an expired processing result", async ({
  page,
}) => {
  await account(page);
  const material = {
    ...card(""),
    status: "processing",
    deadline_at: "2000-01-01T00:00:00Z",
  };
  await page.route("**/api/materials", (route) =>
    route.fulfill({ json: { items: [material] } }),
  );
  await page.route("**/api/materials/statuses", (route) =>
    route.fulfill({ status: 500, json: { code: "internal_error" } }),
  );
  await page.goto("/");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Текущее состояние обработки неизвестно",
  );
  await expect(page.getByRole("article")).toContainText("Обрабатываем…");
  await expect(
    page.getByRole("link", { name: "Открыть оригинал" }),
  ).toHaveCount(0);
  await page.unroute("**/api/materials/statuses");
  await page.route("**/api/materials/statuses", (route) =>
    route.fulfill({
      json: {
        items: [{ ...material, status: "error", error_code: "timeout" }],
        missing_ids: [],
      },
    }),
  );
  await page.getByRole("button", { name: "Повторить обновление" }).click();
  await expect(page.getByRole("article")).toContainText("за 3 минуты");
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
});

test("@processing @errors real source failures show their reason once and retain the original", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const admin = process.env.PLAYWRIGHT_SOURCE_ADMIN;
  expect(admin, "use isolated test or record command").toBeTruthy();
  await account(page);
  await page.goto("/");
  for (const [kind, message] of [
    ["fail", "Сайт не смог отдать статью"],
    ["drop", "соединение с сайтом прервалось"],
    ["empty", "Не удалось найти статью"],
  ]) {
    const path = `/processing/${kind}/browser-${randomUUID()}`;
    await page.getByLabel("Ссылка на статью").fill(`http://source.test${path}`);
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    const article = page.getByRole("article").first();
    await expect(article).toContainText(message, { timeout: 15_000 });
    await expect(
      article.getByRole("link", { name: "Открыть оригинал" }),
    ).toHaveAttribute("href", `http://source.test${path}`);
    expect(
      (await (await page.request.get(`${admin}/stats`)).json())[path],
    ).toBe(1);
  }
});

test("@processing @errors access failures survive reload and manual retry in the same card", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await account(page);
  await page
    .context()
    .route("http://source.test/**", (route) =>
      route.fulfill({ body: "Original" }),
    );
  await page.goto("/");
  for (const [kind, message] of [
    ["login", "нужен вход или подписка"],
    ["subscription", "нужен вход или подписка"],
    ["challenge", "подтвердить, что вы не робот"],
  ]) {
    const url = `http://source.test/processing/${kind}/${randomUUID()}`;
    await page.getByLabel("Ссылка на статью").fill(url);
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    const first = page.getByRole("article").filter({ hasText: kind });
    await expect(first).toContainText(message, { timeout: 15_000 });
    const item = page.locator(`#${await first.getAttribute("id")}`);
    await page.reload();
    await expect(item).toContainText(message);
    const opened = page.waitForEvent("popup");
    await item.getByRole("link", { name: "Открыть оригинал" }).press("Enter");
    const popup = await opened;
    await expect(popup).toHaveURL(url);
    await popup.close();
    await item
      .getByRole("button", { name: "Повторить", exact: true })
      .press("Enter");
    await expect(item).toContainText("Попытка №2");
    await expect(item).toContainText(message, { timeout: 15_000 });
    await expect(item.getByRole("heading").getByRole("link")).toHaveCount(0);
  }
});
