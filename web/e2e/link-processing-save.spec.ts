import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function openList(page: Page) {
  const credentials = {
    email: `save-${randomUUID()}@example.com`,
    password: "Save-Test-Pass",
  };
  expect(
    (
      await page.request.post("/api/auth/register", { data: credentials })
    ).status(),
  ).toBe(201);
  expect(
    (
      await page.request.post("/api/auth/login", { data: credentials })
    ).status(),
  ).toBe(200);
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Здесь будут ваши статьи" }),
  ).toBeVisible();
}

async function save(page: Page, url: string) {
  await page.getByLabel("Ссылка на статью").fill(url);
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
}

test("saves immediately, survives navigation, and returns a duplicate without reordering", async ({
  page,
  browser,
}) => {
  await openList(page);
  const path = randomUUID();
  await save(page, `http://EXAMPLE.com/${path}?utm_source=test&keep=1#part`);
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page.getByRole("article").first()).toContainText(
    "Обрабатываем…",
  );
  await save(page, `https://example.com/${path}/second`);
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect(page.getByRole("article").first()).toContainText(
    `${path}/second`,
  );
  await save(page, `https://example.com/${path}?keep=1`);
  await expect(
    page.getByRole("status").filter({ hasText: "Ссылка уже сохранена" }),
  ).toHaveText("Ссылка уже сохранена");
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect(page.getByRole("article").first()).toContainText(
    `${path}/second`,
  );
  await expect(page.getByRole("article").last()).toBeFocused();
  await page.goto("/login");
  await page.goto("/");
  await expect(page.getByRole("article")).toHaveCount(2);

  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  try {
    const other = await context.newPage();
    await openList(other);
    await expect(other.getByRole("article")).toHaveCount(0);
    await save(other, `https://example.com/${path}?keep=1`);
    await expect(other.getByRole("article")).toHaveCount(1);
  } finally {
    await context.close();
  }
});

test("preserves input after a lost committed response and safely retries", async ({
  page,
}) => {
  await openList(page);
  const url = `https://example.com/lost/${randomUUID()}`;
  await page.route(
    "**/api/materials",
    async (route) => {
      expect((await route.fetch()).status()).toBe(201);
      await route.abort();
    },
    { times: 1 },
  );
  await save(page, url);
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Не удалось сохранить ссылку",
  );
  await expect(page.getByLabel("Ссылка на статью")).toHaveValue(url);
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Ссылка уже сохранена" }),
  ).toHaveText("Ссылка уже сохранена");
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(
    page.getByRole("heading", { name: "Здесь будут ваши статьи" }),
  ).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("article")).toHaveCount(1);
});

test("validates links and allows retrying a failed list request", async ({
  page,
}) => {
  await openList(page);
  await page.route("**/api/materials", (route) => route.abort(), { times: 1 });
  await page.reload();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Не удалось загрузить список",
  );
  await page.getByRole("button", { name: "Повторить загрузку" }).click();
  await expect(
    page.getByRole("heading", { name: "Здесь будут ваши статьи" }),
  ).toBeVisible();
  await save(page, "https://user:pass@example.com/private");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Проверьте ссылку",
  );
  await expect(page.getByLabel("Ссылка на статью")).toBeFocused();
  await expect(page.getByRole("article")).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("article")).toHaveCount(0);
});

test("blocks cross-origin and missing-origin writes through Next.js", async ({
  page,
}) => {
  await openList(page);
  for (const origin of ["", "null", "https://attacker.example"]) {
    const response = await page.request.post("/api/materials", {
      headers: { Origin: origin },
      data: { url: "https://example.com/csrf" },
    });
    expect(response.status()).toBe(403);
    expect(response.headers()["cache-control"]).toBe("no-store");
  }
  expect(
    (await (await page.request.get("/api/materials")).json()).items,
  ).toHaveLength(0);
});

test("shows only the newest 20 cards", async ({ page }) => {
  await openList(page);
  const origin = new URL(page.url()).origin;
  for (let index = 0; index < 21; index++) {
    expect(
      (
        await page.request.post("/api/materials", {
          headers: { Origin: origin },
          data: { url: `https://example.com/limit/${index}` },
        })
      ).status(),
    ).toBe(201);
  }
  await page.reload();
  await expect(page.getByRole("article")).toHaveCount(20);
  await expect(page.getByRole("article").first()).toContainText("/limit/20");
  await expect(page.getByRole("article").last()).toContainText("/limit/1");
  await save(page, "https://example.com/limit/0");
  await expect(
    page.getByRole("status").filter({ hasText: "Ссылка уже сохранена" }),
  ).toHaveText("Ссылка уже сохранена");
  await expect(page.getByRole("article").first()).toContainText("/limit/0");
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
]) {
  test(`save form and cards at ${viewport.width}×${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await openList(page);
    await save(
      page,
      "https://example.com/long-article-path-for-a-reading-list?private=value",
    );
    await expect(page.getByRole("article")).toHaveCount(1);
    await expect(page.getByRole("article")).not.toContainText("private=value");
    await expect(
      page.getByRole("button", { name: "Сохранить", exact: true }),
    ).toBeInViewport();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `../tmp/playwright/visual/issue-2-${viewport.width}.png`,
      fullPage: true,
    });
  });
}
