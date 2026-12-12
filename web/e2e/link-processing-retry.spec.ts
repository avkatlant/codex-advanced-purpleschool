import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function account(page: Page) {
  const data = {
    email: `retry-${randomUUID()}@example.com`,
    password: "Retry-Test-Pass",
  };
  expect(
    (await page.request.post("/api/auth/register", { data })).status(),
  ).toBe(201);
  expect((await page.request.post("/api/auth/login", { data })).status()).toBe(
    200,
  );
}

const failed = () => ({
  id: randomUUID(),
  original_url: `https://example.com/${"long-path-".repeat(15)}?secret=hidden`,
  created_at: "2026-01-01T00:00:00Z",
  deadline_at: "2026-01-01T00:03:00Z",
  attempt_no: 1,
  status: "error",
  error_code: "upstream_error",
});

test("retry keeps list order, blocks double clicks and ignores older polling results", async ({
  page,
}) => {
  await account(page);
  const material = failed();
  const ready = {
    ...failed(),
    status: "ready",
    title: "Другая готовая статья",
  };
  await page.route("**/api/materials", (route) =>
    route.fulfill({ json: { items: [ready, material] } }),
  );
  let retries = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/retry", async (route) => {
    retries++;
    expect(route.request().postDataJSON()).toEqual({ expected_attempt_no: 1 });
    await gate;
    await route.fulfill({
      status: 202,
      json: { material: { ...material, status: "processing", attempt_no: 2 } },
    });
  });
  let polls = 0;
  await page.route("**/api/materials/statuses", (route) => {
    polls++;
    return route.fulfill({
      json: {
        items: [
          polls === 1
            ? material
            : {
                ...material,
                status: "ready",
                title: "Статья после повтора",
                attempt_no: 2,
              },
        ],
        missing_ids: [],
      },
    });
  });
  await page.goto("/");
  const article = page.getByRole("article").nth(1);
  const retry = article.getByRole("button", {
    name: /^(Повторить|Запускаем…)$/,
  });
  await expect(
    page
      .getByRole("article")
      .first()
      .getByRole("button", { name: "Повторить", exact: true }),
  ).toHaveCount(0);
  for (const [width, height] of [
    [390, 844],
    [768, 1024],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await retry.focus();
    await expect(retry).toBeFocused();
    expect(
      await retry.evaluate((el) => getComputedStyle(el).outlineStyle),
    ).not.toBe("none");
    expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `../tmp/playwright/visual/issue-8-retry-${width}.png`,
      fullPage: true,
    });
  }
  await page.keyboard.press("Enter");
  await expect(retry).toHaveText("Запускаем…");
  await page.keyboard.press("Enter");
  expect(retries).toBe(1);
  release();
  await expect(article).toContainText("Обрабатываем…");
  await expect(article).toBeFocused();
  await expect.poll(() => polls).toBeGreaterThanOrEqual(1);
  await expect(article).toContainText("Обрабатываем…");
  await expect(article).toContainText("Статья после повтора", {
    timeout: 10_000,
  });
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect(page.getByRole("article").first()).toContainText(ready.title);
  await expect(
    article.getByRole("button", { name: "Повторить", exact: true }),
  ).toHaveCount(0);
});

test("retry reports request failures and reconciles conflicts without inventing a new attempt", async ({
  page,
}) => {
  await account(page);
  const material = failed();
  await page.route("**/api/materials", (route) =>
    route.fulfill({ json: { items: [material] } }),
  );
  let status = 502;
  await page.route("**/retry", (route) =>
    route.fulfill({
      status,
      json: { code: status === 401 ? "unauthorized" : "retry_conflict" },
    }),
  );
  await page.route("**/api/materials/statuses", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            ...material,
            attempt_no: 3,
            status: "error",
            error_code: "fetch_failed",
          },
        ],
        missing_ids: [],
      },
    }),
  );
  await page.goto("/");
  const retry = page.getByRole("button", { name: "Повторить", exact: true });
  await retry.click();
  await expect(page.getByRole("article").getByRole("alert")).toContainText(
    "Не удалось получить результат",
  );
  status = 401;
  await retry.click();
  await expect(page.getByRole("article").getByRole("alert")).toContainText(
    "Сессия истекла",
  );
  await expect(
    page.getByRole("article").getByRole("link", { name: "Войти" }),
  ).toHaveAttribute("href", "/login");
  status = 409;
  await retry.click();
  await expect(page.getByRole("article")).toContainText(
    "соединение с сайтом прервалось",
  );
  await expect(page.getByRole("article").getByRole("alert")).toHaveCount(0);
  await expect(retry).toBeVisible();
  await page.unroute("**/api/materials/statuses");
  await page.route("**/api/materials/statuses", (route) =>
    route.fulfill({ json: { items: [], missing_ids: [material.id] } }),
  );
  await retry.click();
  await expect(page.getByRole("article")).toHaveCount(0);
});

test("@processing @errors manual retry survives a lost committed response, fails again and reads the recovered source", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const admin = process.env.PLAYWRIGHT_SOURCE_ADMIN;
  expect(admin, "use the isolated test or recording command").toBeTruthy();
  await account(page);
  const path = `/processing/fail/retry-${randomUUID()}`;
  await page.goto("/");
  await page.getByLabel("Ссылка на статью").fill(`http://source.test${path}`);
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  const article = page.getByRole("article").first();
  await expect(article).toContainText("Сайт не смог отдать статью", {
    timeout: 15_000,
  });
  const first = (await (await page.request.get("/api/materials")).json())
    .items[0];
  expect(
    (
      await page.request.post(`/api/materials/${first.id}/retry`, {
        data: { expected_attempt_no: 1 },
        headers: { Origin: "https://attacker.example" },
      })
    ).status(),
  ).toBe(403);
  await page
    .getByLabel("Ссылка на статью")
    .fill(`http://source.test/processing/ok/newer-${randomUUID()}`);
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  const target = page.locator(`#material-${first.id}`);
  const count = async () =>
    (await (await page.request.get(`${admin}/stats`)).json())[path];
  await page.waitForTimeout(2500);
  expect(await count()).toBe(1);
  await page.route(
    `**/api/materials/${first.id}/retry`,
    async (route) => {
      const response = await route.fetch();
      expect(response.status()).toBe(202);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await target.getByRole("button", { name: "Повторить", exact: true }).click();
  await expect(target.getByRole("alert")).toContainText(
    "Не удалось получить результат",
  );
  await expect.poll(count).toBe(2);
  // The client still has attempt 1; retry must conflict and fetch the actual attempt 2.
  await target.getByRole("button", { name: "Повторить", exact: true }).click();
  await expect(target.getByRole("alert")).toHaveCount(0);
  await expect(target).toContainText("Сайт не смог отдать статью");
  expect(await count()).toBe(2);
  await page.waitForTimeout(2500);
  expect(await count()).toBe(2);
  expect(
    (
      await page.request.post(
        `${admin}/recover?path=${encodeURIComponent(path)}`,
      )
    ).ok(),
  ).toBe(true);
  await target.getByRole("button", { name: "Повторить", exact: true }).click();
  await expect(target).toContainText("Готово к чтению", { timeout: 15_000 });
  const items = (await (await page.request.get("/api/materials")).json()).items;
  expect(items).toHaveLength(2);
  expect(items[1]).toMatchObject({
    id: first.id,
    created_at: first.created_at,
    attempt_no: 3,
    status: "ready",
  });
  expect(await count()).toBe(3);
  await expect(
    target.getByRole("button", { name: "Повторить", exact: true }),
  ).toHaveCount(0);
  await target.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/materials/${first.id}$`));
  await expect(page.getByRole("article")).toContainText("ПУНКТ_СТАТЬИ");
});
