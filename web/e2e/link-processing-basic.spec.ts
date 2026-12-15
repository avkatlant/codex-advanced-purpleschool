import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function account(page: Page) {
  const credentials = {
    email: `reader-${randomUUID()}@example.com`,
    password: "Reader-Test-Pass",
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
}

async function save(page: Page, url: string) {
  await page.getByLabel("Ссылка на статью").fill(url);
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
}

const card = (
  id = randomUUID(),
  attempt = 1,
  status = "processing",
  title = "",
) => ({
  id,
  attempt_no: attempt,
  status,
  title,
  original_url: `https://example.com/${id}`,
  created_at: "2026-12-11T00:00:00Z",
  deadline_at: "2026-12-11T00:03:00Z",
});

test("batches only processing cards, pauses hidden polling, resumes on focus and separates polling errors", async ({
  page,
}) => {
  await account(page);
  const first = card();
  const second = card();
  const ready = card(randomUUID(), 1, "ready", "Уже готовая");
  await page.route("**/api/materials", (route) =>
    route.fulfill({ json: { items: [ready, second, first] } }),
  );
  let requests = 0;
  let failed = false;
  let finish = false;
  await page.route("**/api/materials/statuses", async (route) => {
    requests++;
    expect(route.request().postDataJSON().ids).toEqual([second.id, first.id]);
    if (failed)
      return route.fulfill({ status: 502, json: { code: "api_unavailable" } });
    await route.fulfill({
      json: {
        items: finish
          ? [
              { ...first, status: "ready", title: "Новая статья" },
              { ...second, status: "error" },
            ]
          : [first, second],
        missing_ids: [],
      },
    });
  });
  await page.goto("/");
  await expect(page.getByRole("article")).toHaveCount(3);
  await page
    .getByRole("article")
    .last()
    .evaluate((node) => node.setAttribute("data-persisted", "yes"));
  await expect.poll(() => requests).toBe(1);
  // Deterministic visibility events cover background tabs in headless Chromium.
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(2300);
  expect(requests).toBe(1);
  failed = true;
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Не удалось обновить статусы",
  );
  expect(requests).toBe(2);
  await expect(page.getByRole("article").first()).toContainText(
    "Готово к чтению",
  );
  await expect(page.getByRole("article").last()).toContainText("Обрабатываем…");
  failed = false;
  finish = true;
  await page.getByRole("button", { name: "Повторить обновление" }).click();
  await expect(page.getByRole("link", { name: "Новая статья" })).toBeVisible();
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("article").nth(1)).toContainText(
    "Не удалось обработать",
  );
  await expect(page.getByRole("article").last()).toHaveAttribute(
    "data-persisted",
    "yes",
  );
  await expect(page.getByRole("article").first()).toHaveAttribute(
    "id",
    `material-${ready.id}`,
  );
  const stopped = requests;
  await page.waitForTimeout(2200);
  expect(requests).toBe(stopped);
});

test("polling a saved duplicate keeps focus in the next link input", async ({
  page,
}) => {
  await account(page);
  const material = card();
  await page.route("**/api/materials", (route) =>
    route.fulfill({
      json:
        route.request().method() === "POST"
          ? { material, code: "already_saved" }
          : { items: [material] },
    }),
  );
  let requests = 0;
  await page.route("**/api/materials/statuses", (route) => {
    requests++;
    return route.fulfill({ json: { items: [material], missing_ids: [] } });
  });
  await page.goto("/");
  await expect(page.getByRole("article")).toHaveCount(1);
  await save(page, material.original_url);
  await expect(page.getByRole("article")).toBeFocused();
  await page.getByLabel("Ссылка на статью").fill("https://example.com/next");
  const before = requests;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => requests).toBeGreaterThan(before);
  await expect(page.getByLabel("Ссылка на статью")).toBeFocused();
  await expect(page.getByLabel("Ссылка на статью")).toHaveValue(
    "https://example.com/next",
  );
});

test("ignores an older attempt and removes missing IDs without moving remaining cards", async ({
  page,
}) => {
  await account(page);
  const current = card(randomUUID(), 2);
  const missing = card();
  await page.route("**/api/materials", (route) =>
    route.fulfill({ json: { items: [current, missing] } }),
  );
  await page.route("**/api/materials/statuses", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            ...current,
            attempt_no: 1,
            status: "ready",
            title: "Устаревший ответ",
          },
        ],
        missing_ids: [missing.id],
      },
    }),
  );
  await page.goto("/");
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page.getByRole("article")).toContainText("Обрабатываем…");
  await expect(page.getByText("Устаревший ответ")).toHaveCount(0);
  await page.unroute("**/api/materials/statuses");
  await page.route("**/api/materials/statuses", (route) =>
    route.fulfill({
      json: { items: [{ ...current, status: "ready" }], missing_ids: [] },
    }),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(
    page.getByRole("link", { name: `example.com/${current.id}` }),
  ).toBeVisible();
});

test("reader exposes loading, not_ready, read failure, missing and expired session with retry", async ({
  page,
}) => {
  await account(page);
  const id = randomUUID();
  const material = {
    ...card(id, 1, "ready", "Статья для чтения"),
    published_copy_id: randomUUID(),
    published_attempt_no: 1,
  };
  await page.route(`**/api/materials/${id}`, (route) =>
    route.fulfill({ json: { material } }),
  );
  let status = 409;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  await page.route(`**/api/materials/${id}/content`, async (route) => {
    if (first) {
      first = false;
      await held;
    }
    if (status !== 200)
      return route.fulfill({
        status,
        json: { code: status === 409 ? "not_ready" : "error" },
      });
    return route.fulfill({
      json: {
        id: material.published_copy_id,
        attempt_no: material.published_attempt_no,
        material,
        title: "Статья для чтения",
        html: "<p>Сохранённый текст.</p>",
        final_url: "https://example.com/article",
      },
    });
  });
  await page.goto(`/materials/${id}`);
  await expect(page.getByRole("status")).toHaveText("Загружаем статью…");
  release();
  await expect(
    page.getByRole("heading", { name: "Статья ещё не готова" }),
  ).toBeVisible();
  status = 502;
  await page.getByRole("button", { name: "Повторить получение" }).click();
  await expect(
    page.getByRole("heading", { name: "Не удалось загрузить статью" }),
  ).toBeVisible();
  status = 404;
  await page.getByRole("button", { name: "Повторить получение" }).click();
  await expect(
    page.getByRole("heading", { name: "Статья недоступна" }),
  ).toBeVisible();
  await page.screenshot({
    path: "../tmp/playwright/visual/issue-6-reader-error.png",
    fullPage: true,
  });
  status = 200;
  await page.getByRole("button", { name: "Повторить получение" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("article")).toHaveText("Сохранённый текст.");
  await expect(
    page.getByRole("heading", { name: "Статья для чтения" }),
  ).toBeFocused();
  status = 401;
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Сессия истекла" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Войти", exact: true }),
  ).toBeVisible();
});

test("Next.js personal routes require a session, enforce origin and keep owner isolation", async ({
  page,
  browser,
}) => {
  await account(page);
  const origin = new URL(test.info().project.use.baseURL!).origin;
  const saved = await page.request.post("/api/materials", {
    headers: { Origin: origin },
    data: { url: `https://example.com/private/${randomUUID()}` },
  });
  expect(saved.status()).toBe(201);
  const { material } = await saved.json();
  const detailPath = `/api/materials/${material.id}`;
  const detail = await page.request.get(detailPath);
  expect(detail.status()).toBe(200);
  expect(detail.headers()["cache-control"]).toBe("no-store");
  expect(detail.headers()["x-content-type-options"]).toBe("nosniff");
  const metadata = await detail.json();
  expect(metadata.material).toMatchObject({
    id: material.id,
    attempt_no: 1,
    original_url: material.original_url,
  });
  expect(metadata.copy).toBeNull();
  expect(metadata).not.toHaveProperty("html");
  const path = `/api/materials/${material.id}/content`;
  expect((await page.request.get(path)).status()).toBe(409);
  for (const bad of ["", "null", "https://attacker.example"]) {
    expect(
      (
        await page.request.post("/api/materials/statuses", {
          headers: { Origin: bad },
          data: { ids: [material.id] },
        })
      ).status(),
    ).toBe(403);
  }
  const other = await browser.newContext({ baseURL: origin });
  try {
    const guestDetail = await other.request.get(detailPath);
    expect(guestDetail.status()).toBe(401);
    expect(guestDetail.headers()["cache-control"]).toBe("no-store");
    expect((await other.request.get(path)).status()).toBe(401);
    expect(
      (
        await other.request.post("/api/materials/statuses", {
          headers: { Origin: origin },
          data: { ids: [material.id] },
        })
      ).status(),
    ).toBe(401);
    const otherPage = await other.newPage();
    await otherPage.goto(`/materials/${material.id}`);
    await expect(
      otherPage.getByRole("heading", { name: "Войдите для чтения" }),
    ).toBeVisible();
    await account(otherPage);
    const foreignDetail = await other.request.get(detailPath);
    expect(foreignDetail.status()).toBe(404);
    expect(foreignDetail.headers()["cache-control"]).toBe("no-store");
    const denied = await other.request.get(path);
    expect(denied.status()).toBe(404);
    expect(denied.headers()["cache-control"]).toBe("no-store");
    const statuses = await other.request.post("/api/materials/statuses", {
      headers: { Origin: origin },
      data: { ids: [material.id] },
    });
    expect(await statuses.json()).toEqual({
      items: [],
      missing_ids: [material.id],
    });
  } finally {
    await other.close();
  }
  expect(
    (
      await page.request.delete(detailPath, {
        headers: { Origin: origin },
      })
    ).status(),
  ).toBe(204);
  const deletedDetail = await page.request.get(detailPath);
  expect(deletedDetail.status()).toBe(404);
  expect(deletedDetail.headers()["cache-control"]).toBe("no-store");
});

test("@processing saves slow and second articles, survives navigation and reads the real sanitized copy after source shutdown", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const admin = process.env.PLAYWRIGHT_SOURCE_ADMIN;
  expect(
    admin,
    "use make test-link-processing or make record-link-processing",
  ).toBeTruthy();
  await account(page);
  const origin = new URL(test.info().project.use.baseURL!).origin;
  const outgoing: string[] = [];
  page.on("request", (req) => {
    if (!req.url().startsWith(origin)) outgoing.push(req.url());
  });
  const heldPath = `/processing/hold/browser-${randomUUID()}`;
  await page.goto("/");
  await save(page, `http://source.test${heldPath}`);
  await expect(page.getByRole("article")).toHaveCount(1);
  await save(page, `http://source.test/processing/ok/browser-${randomUUID()}`);
  await expect(page.getByRole("article")).toHaveCount(2);
  const ids = await page
    .getByRole("article")
    .evaluateAll((nodes) => nodes.map((node) => node.id));
  await page.goto("/login");
  await page.goto("/");
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`${admin}/stats`)).json())[heldPath] ??
        0,
    )
    .toBe(1);
  expect(
    (await page.request.post(`${admin}/release?path=${heldPath}`)).status(),
  ).toBe(200);
  await expect(
    page.getByRole("link", { name: "Проверочная статья", exact: true }),
  ).toHaveCount(2, { timeout: 20_000 });
  expect(
    await page
      .getByRole("article")
      .evaluateAll((nodes) => nodes.map((node) => node.id)),
  ).toEqual(ids);
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({
      width,
      height: width === 390 ? 844 : width === 768 ? 1024 : 900,
    });
    await page.screenshot({
      path: `../tmp/playwright/visual/issue-6-list-${width}.png`,
      fullPage: true,
    });
  }
  await page
    .getByRole("link", { name: "Проверочная статья", exact: true })
    .first()
    .focus();
  await expect(
    page.getByRole("link", { name: "Проверочная статья", exact: true }).first(),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/materials\/[^/]+$/);
  await expect(page.getByRole("article")).toContainText("ПУНКТ_СТАТЬИ");
  const id = page.url().split("/").at(-1);
  const copy = await page.request.get(`/api/materials/${id}/content`);
  expect(copy.headers()["cache-control"]).toBe("no-store");
  const { html } = await copy.json();
  expect(await page.getByRole("article").innerHTML()).toBe(html);
  await expect(
    page.getByRole("article").locator("script,style,img,iframe,[onclick]"),
  ).toHaveCount(0);
  await expect(page.getByRole("article")).not.toContainText("МЕНЮ_САЙТА");
  const response = await page.request.get(`/materials/${id}`);
  expect(response.headers()["content-security-policy"]).toContain(
    "img-src 'self'",
  );
  expect(response.headers()["content-security-policy"]).toContain("'nonce-");
  const tables: { id: string; length: number }[] = [];
  for (const length of [24, 25, 200]) {
    const saved = await page.request.post("/api/materials", {
      headers: { Origin: origin },
      data: {
        url: `http://source.test/processing/table-${length}/offline-${randomUUID()}`,
      },
    });
    expect(saved.status()).toBe(201);
    const { material } = await saved.json();
    await expect
      .poll(
        async () =>
          (
            await (
              await page.request.post("/api/materials/statuses", {
                headers: { Origin: origin },
                data: { ids: [material.id] },
              })
            ).json()
          ).items[0].status,
        { timeout: 20_000 },
      )
      .toBe("ready");
    tables.push({ id: material.id, length });
  }
  const illustrations: { id: string; path: string; bytes: Buffer }[] = [];
  for (const kind of [
    "normal",
    "lazy",
    "srcset",
    "picture",
    "combined",
    "div-normal",
    "div-lazy",
    "div-srcset",
    "div-picture",
    "div-combined",
  ]) {
    const saved = await page.request.post("/api/materials", {
      headers: { Origin: origin },
      data: {
        url: `http://source.test/processing/images-${kind}/offline-${randomUUID()}`,
      },
    });
    expect(saved.status()).toBe(201);
    const { material } = await saved.json();
    await expect
      .poll(
        async () =>
          (
            await (
              await page.request.get(`/api/materials/${material.id}/content`)
            ).json()
          ).quality,
        { timeout: 20_000 },
      )
      .toBe("complete");
    const path = `/api/materials/${material.id}/resources/1-1`;
    const response = await page.request.get(path);
    expect(response.status()).toBe(200);
    illustrations.push({ id: material.id, path, bytes: await response.body() });
  }
  expect((await page.request.post(`${admin}/stop`)).status()).toBe(200);
  for (const item of illustrations) {
    const response = await page.request.get(item.path);
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toBe("no-store");
    expect(response.headers()["content-type"]).toBe("image/png");
    expect(await response.body()).toEqual(item.bytes);
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/materials/${item.id}`);
      const image = page.getByRole("img", { name: "Описание" });
      await expect(image).toBeVisible();
      await expect
        .poll(() =>
          image.evaluate((node) => (node as HTMLImageElement).naturalWidth),
        )
        .toBeGreaterThan(0);
      await expect(
        page.getByText("Подпись иллюстрации", { exact: true }),
      ).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
  }
  await page.goto(`/materials/${id}`);

  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({
      width,
      height: width === 390 ? 844 : width === 768 ? 1024 : 900,
    });
    await page.reload();
    await expect(page.getByRole("article")).toContainText("ЦИТАТА_СТАТЬИ");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `../tmp/playwright/visual/issue-6-reader-${width}.png`,
      fullPage: true,
    });
  }
  // Actual HTTP and HTTPS listeners are stopped above, not mocked browser requests.
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    for (const table of tables) {
      await page.goto(`/materials/${table.id}`);
      await expect(
        page.getByRole("heading", { name: "Данные", exact: true }),
      ).toBeVisible();
      const content = page.getByRole("article");
      await expect(
        content
          .locator("tbody tr")
          .first()
          .locator("td")
          .filter({ hasNotText: "Широкая таблица" }),
      ).toHaveText([
        `${"x".repeat(table.length)}Вложенный пункт`,
        "9000",
        "8000",
      ]);
      await expect(content.locator("thead th").first()).toHaveText("Строка");
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: `../tmp/playwright/visual/html-offline-${table.length}-${viewport.width}.png`,
        fullPage: true,
      });
    }
  }
  await page.goto(`/materials/${id}`);
  await page.getByRole("link", { name: "К списку статей" }).click();
  await expect(page).toHaveURL(`${origin}/`);
  await page
    .getByRole("link", { name: "Проверочная статья", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(/\/materials\/[^/]+$/);
  await expect(page.getByRole("article")).toContainText("ПУНКТ_СТАТЬИ");
  expect(await page.getByRole("article").innerHTML()).toBe(html);
  expect(outgoing).toEqual([]);
  const other = await browser.newContext({ baseURL: origin });
  try {
    for (const item of illustrations)
      expect((await other.request.get(item.path)).status()).toBe(401);
    const otherPage = await other.newPage();
    await account(otherPage);
    for (const item of illustrations)
      expect((await other.request.get(item.path)).status()).toBe(404);
    const removed = illustrations[0];
    expect(
      (
        await page.request.delete(`/api/materials/${removed.id}`, {
          headers: { Origin: origin },
        })
      ).status(),
    ).toBe(204);
    expect((await page.request.get(removed.path)).status()).toBe(404);
    expect(
      (await other.request.get(`/api/materials/${id}/content`)).status(),
    ).toBe(404);
    await otherPage.goto(`/materials/${id}`);
    await expect(
      otherPage.getByRole("heading", { name: "Статья недоступна" }),
    ).toBeVisible();
    await expect(otherPage.getByRole("article")).toHaveCount(0);
  } finally {
    await other.close();
  }
});
