import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function account(page: Page) {
  const credentials = {
    email: `html-${randomUUID()}@example.com`,
    password: "HTML-Test-Pass",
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

// Includes non-article failures, so runs with the errors group before the
// basic processing test shuts down both real source listeners.
test("@processing @errors formatted HTML, partial warnings and non-articles across viewports", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await account(page);
  await page.goto("/");
  const origin = new URL(page.url()).origin;
  const saved: { id: string; kind: string; quality: string }[] = [];
  for (const [kind, quality] of [
    ["table-24", "complete"],
    ["table-25", "complete"],
    ["table-200", "complete"],
    ["images-normal", "complete"],
    ["images-lazy", "complete"],
    ["images-srcset", "complete"],
    ["images-picture", "complete"],
    ["images-combined", "complete"],
    ["images-div-normal", "complete"],
    ["images-div-lazy", "complete"],
    ["images-div-srcset", "complete"],
    ["images-div-picture", "complete"],
    ["images-div-combined", "complete"],
    ["images-missing", "partial"],
    ["short", "complete"],
    ["teaser", "partial"],
    ["partial", "partial"],
    ["loss", "partial"],
  ]) {
    const response = await page.request.post("/api/materials", {
      headers: { Origin: origin },
      data: { url: `http://source.test/processing/${kind}/${randomUUID()}` },
    });
    expect(response.status()).toBe(201);
    const { material } = await response.json();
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
    const content = await page.request.get(
      `/api/materials/${material.id}/content`,
    );
    expect(content.status()).toBe(200);
    expect((await content.json()).quality).toBe(quality);
    expect(await content.text()).not.toContain('"diagnostics"');
    saved.push({ id: material.id, kind, quality });
  }
  await page.reload();
  for (const item of saved) {
    const card = page.locator(`#material-${item.id}`);
    await expect(card).toContainText(
      item.quality === "partial"
        ? "Статья сохранена не полностью"
        : "Готово к чтению",
    );
    if (item.quality === "partial") {
      await expect(
        card.getByRole("link", { name: "Открыть оригинал" }),
      ).toHaveAttribute("rel", "noopener noreferrer");
      await expect(
        card.getByRole("button", { name: "Повторить", exact: true }),
      ).toBeEnabled();
    }
  }
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    for (const item of saved) {
      await page.goto(`/materials/${item.id}`);
      await expect(
        page.getByRole("article", { name: "Сохранённая статья" }),
      ).toBeVisible();
      await expect(page.getByRole("heading").first()).toBeFocused();
      if (item.quality === "partial") {
        await expect(
          page.getByRole("region", { name: "Неполная копия" }),
        ).toContainText("Статья сохранена не полностью");
        const original = page.getByRole("link", { name: "Открыть оригинал" });
        await expect(original).toHaveAttribute(
          "href",
          /^http:\/\/source.test\//,
        );
        await expect(original).toHaveAttribute("rel", "noopener noreferrer");
        await original.focus();
        await expect(original).toBeFocused();
      }
      if (item.kind.startsWith("images-")) {
        const article = page.getByRole("article", {
          name: "Сохранённая статья",
        });
        await expect(article.locator("figcaption")).toHaveText(
          "Подпись иллюстрации",
        );
        const images = article.locator("img");
        await expect(images).toHaveCount(
          item.kind === "images-missing" ? 0 : 1,
        );
        if (item.kind !== "images-missing") {
          await expect(images).toHaveAttribute("alt", "Описание");
          await expect(images).toHaveAttribute(
            "src",
            new RegExp(`^/api/materials/${item.id}/resources/1-1$`),
          );
          await expect
            .poll(() =>
              images.evaluate(
                (node) => (node as HTMLImageElement).naturalWidth,
              ),
            )
            .toBeGreaterThan(0);
        }
        expect(
          await article
            .locator("[srcset],[data-src],picture,source,style")
            .count(),
        ).toBe(0);
      }
      if (item.kind.startsWith("table-")) {
        await expect(
          page.getByRole("heading", { name: "Данные", exact: true }),
        ).toBeVisible();
        const region = page.getByRole("region", { name: "Таблица: Измерения" });
        await region.focus();
        await expect(region).toBeFocused();
        const table = page.getByRole("table");
        await expect(table.locator("thead th")).toHaveText(
          item.kind === "table-200"
            ? ["Строка", "D", "A", "B", ...Array(8).fill("Дополнение")]
            : ["Строка", "D", "A", "B"],
        );
        await expect(
          table
            .locator("tbody tr")
            .first()
            .locator("td")
            .filter({ hasNotText: "Широкая таблица" }),
        ).toHaveText([
          `${"x".repeat(Number(item.kind.split("-")[1]))}Вложенный пункт`,
          "9000",
          "8000",
        ]);
        if (viewport.width === 390 || item.kind === "table-200") {
          expect(
            await region.evaluate(
              (node) => node.scrollWidth > node.clientWidth,
            ),
          ).toBe(true);
          await page.keyboard.press("ArrowRight");
          await expect
            .poll(() => region.evaluate((node) => node.scrollLeft))
            .toBeGreaterThan(0);
        }
        await expect(page.getByText("ПОСТОРОННЯЯ_ТАБЛИЦА")).toHaveCount(0);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: `../tmp/playwright/visual/html-${item.kind}-${viewport.width}.png`,
        fullPage: true,
      });
    }
  }
  for (const [kind, code, message] of [
    ["login", "access_restricted", "нужен вход или подписка"],
    ["subscription", "access_restricted", "нужен вход или подписка"],
    ["challenge", "challenge", "подтвердить, что вы не робот"],
    ["home", "article_not_found", "Не удалось найти статью."],
    ["catalog", "article_not_found", "Не удалось найти статью."],
    ["publications", "article_not_found", "Не удалось найти статью."],
  ]) {
    const response = await page.request.post("/api/materials", {
      headers: { Origin: origin },
      data: { url: `http://source.test/processing/${kind}/${randomUUID()}` },
    });
    const { material } = await response.json();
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
          ).items[0].error_code,
      )
      .toBe(code);
    await page.goto("/");
    await expect(page.locator(`#material-${material.id}`)).toContainText(
      message,
    );
    expect(
      (
        await page.request.get(`/api/materials/${material.id}/content`)
      ).status(),
    ).toBe(409);
  }
});

test("@processing @errors partial retry keeps images readable, replaces partial and reports a failed retry", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const admin = process.env.PLAYWRIGHT_SOURCE_ADMIN;
  expect(admin, "use the isolated test/recording stack").toBeTruthy();
  await account(page);
  await page.goto("/");
  const path = `/processing/images-retry/ui-${randomUUID()}`;
  const stats = async () =>
    await (await page.request.get(`${admin}/stats`)).json();
  const release = async (article: string, drop = false) => {
    expect(
      (
        await page.request.post(
          `${admin}/release?path=${encodeURIComponent(path)}&article=${encodeURIComponent(article)}${drop ? "&drop=1" : ""}`,
        )
      ).ok(),
    ).toBe(true);
  };
  await page.getByLabel("Ссылка на статью").fill(`http://source.test${path}`);
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  const card = page.getByRole("article");
  await expect(card).toContainText("Статья сохранена не полностью", {
    timeout: 15_000,
  });
  const id = (await card.getAttribute("id"))!.replace("material-", "");
  const content = async () =>
    await (await page.request.get(`/api/materials/${id}/content`)).json();
  const first = await content();
  expect(first.material).toMatchObject({
    attempt_no: 1,
    published_attempt_no: 1,
    quality: "partial",
  });
  const reader = await page.context().newPage();
  let retries = 0;
  await page.route(`**/api/materials/${id}/retry`, async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      expected_attempt_no: ++retries,
    });
    await route.continue();
  });
  const retry = card.getByRole("button", { name: "Повторить", exact: true });
  const article = reader.getByRole("article", { name: "Сохранённая статья" });
  const image = article.locator("img");
  try {
    await retry.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await stats())[path]).toBe(2);
    expect(retries).toBe(1);
    await expect(card).toContainText("Попытка №2: Обрабатываем…");
    await expect(card).toContainText("Версия №1");
    await expect(retry).toHaveCount(0);
    const beforeReading = await stats();
    await reader.goto(
      (await card.getByRole("link").first().getAttribute("href")) as string,
    );
    await expect(article).toBeVisible();
    await expect(
      reader.getByText("Доступна прежняя копия.", { exact: false }),
    ).toBeVisible();
    await expect(image).toHaveAttribute(
      "src",
      `/api/materials/${id}/resources/1-1`,
    );
    await expect
      .poll(() =>
        image.evaluate((node) => (node as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);
    expect(await stats()).toEqual(beforeReading);

    // Another incomplete result publishes its own version and stays retryable.
    await release("/images-retry");
    await expect(card).toContainText("Версия №2", { timeout: 15_000 });
    await expect(retry).toBeVisible();
    await expect(
      reader.getByRole("region", { name: "Новая версия" }),
    ).toBeVisible();
    await expect(reader.getByText("Версия №1", { exact: true })).toBeVisible();
    await reader.getByRole("button", { name: "Обновить материал" }).click();
    await expect(image).toHaveAttribute(
      "src",
      `/api/materials/${id}/resources/2-1`,
    );
    await expect
      .poll(() =>
        image.evaluate((node) => (node as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);
    const second = await content();
    expect(second.id).not.toBe(first.id);
    expect(second.material.quality).toBe("partial");
    const detail = await page.request.get(`/api/materials/${id}`);
    expect(detail.status()).toBe(200);
    expect(detail.headers()["cache-control"]).toBe("no-store");
    const metadata = await detail.json();
    expect(metadata.material).toMatchObject({
      published_copy_id: second.id,
      published_attempt_no: 2,
      attempt_no: 2,
      status: "ready",
    });
    expect(metadata.copy.id).toBe(second.id);
    expect(metadata).not.toHaveProperty("html");
    expect(
      (await page.request.get(`/api/materials/${id}/resources/1-1`)).status(),
    ).toBe(404);

    await retry.click();
    await expect.poll(async () => (await stats())[path]).toBe(3);
    await release("/images-normal", true);
    await expect(card).toContainText("Не удалось повторить сохранение", {
      timeout: 15_000,
    });
    await expect(card).toContainText("Версия №2");
    await expect(retry).toBeVisible();
    await expect(
      reader
        .getByRole("status")
        .filter({ hasText: "Не удалось повторить сохранение" }),
    ).toBeVisible();
    const afterFailure = await stats();
    await reader.reload();
    await expect(article).toBeVisible();
    await expect
      .poll(() =>
        image.evaluate((node) => (node as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);
    expect((await content()).id).toBe(second.id);
    expect(await stats()).toEqual(afterFailure);

    await retry.click();
    await expect.poll(async () => (await stats())[path]).toBe(4);
    await release("/images-normal");
    await expect(card).toContainText("Готово к чтению", { timeout: 15_000 });
    await expect(card).toContainText("Версия №4");
    await expect(retry).toHaveCount(0);
    await reader.getByRole("button", { name: "Обновить материал" }).click();
    await expect(
      reader.getByRole("region", { name: "Неполная копия" }),
    ).toHaveCount(0);
    await expect(image).toHaveAttribute(
      "src",
      `/api/materials/${id}/resources/4-1`,
    );
    await expect
      .poll(() =>
        image.evaluate((node) => (node as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);
    expect((await stats())[path]).toBe(4);
    expect(retries).toBe(3);
  } finally {
    // Do not leave the shared worker waiting if an assertion fails mid-retry.
    await page.request.post(
      `${admin}/release?path=${encodeURIComponent(path)}&drop=1`,
    );
    await reader.close();
  }
});

const partialCard = () => ({
  id: randomUUID(),
  original_url: "https://example.com/article",
  created_at: "2026-12-15T00:00:00Z",
  deadline_at: "2026-12-15T00:03:00Z",
  title: "Статья с иллюстрацией",
  attempt_no: 1,
  published_attempt_no: 1,
  published_copy_id: randomUUID(),
  status: "ready",
  quality: "partial",
});

test("reader checks versions only while visible, preserves text on polling failure and closes deleted content", async ({
  page,
}) => {
  await account(page);
  const first = partialCard();
  let current = first;
  let detailStatus = 200;
  let polls = 0;
  let reads = 0;
  await page.route(`**/api/materials/${first.id}`, (route) => {
    polls++;
    return route.fulfill({ status: detailStatus, json: { material: current } });
  });
  await page.route(`**/api/materials/${first.id}/content`, (route) => {
    reads++;
    return route.fulfill({
      json: {
        id: current.published_copy_id,
        attempt_no: current.published_attempt_no,
        title: current.title,
        html: `<p>Текст версии ${current.published_attempt_no}</p>`,
        final_url: current.original_url,
        quality: current.quality,
        material: current,
      },
    });
  });
  await page.goto(`/materials/${first.id}`);
  const article = page.getByRole("article", { name: "Сохранённая статья" });
  await expect(article).toHaveText("Текст версии 1");
  detailStatus = 502;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(
    page.getByRole("status").filter({ hasText: "Не удалось проверить версию" }),
  ).toBeVisible();
  await expect(article).toHaveText("Текст версии 1");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const paused = polls;
  detailStatus = 200;
  current = {
    ...first,
    published_copy_id: randomUUID(),
    published_attempt_no: 2,
    attempt_no: 2,
  };
  await page.waitForTimeout(2300);
  expect(polls).toBe(paused);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await expect(
    page.getByRole("region", { name: "Новая версия" }),
  ).toBeVisible();
  await expect(article).toHaveText("Текст версии 1");
  expect(reads).toBe(1);
  await page.getByRole("button", { name: "Обновить материал" }).focus();
  await page.keyboard.press("Enter");
  await expect(article).toHaveText("Текст версии 2");
  expect(reads).toBe(2);
  await expect(page.getByRole("heading").first()).toBeFocused();
  await expect(page.getByRole("region", { name: "Новая версия" })).toHaveCount(
    0,
  );
  detailStatus = 404;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(
    page.getByRole("heading", { name: "Статья недоступна" }),
  ).toBeVisible();
  await expect(article).toHaveCount(0);
});

for (const delayed of ["statuses", "list"]) {
  test(`late ${delayed} snapshot cannot roll back a finished attempt with the same number`, async ({
    page,
  }) => {
    await account(page);
    const processing = {
      ...partialCard(),
      attempt_no: 2,
      status: "processing",
    };
    const finished = {
      ...processing,
      status: "ready",
      published_copy_id: randomUUID(),
      published_attempt_no: 2,
      title: "Новая версия статьи",
      quality: "complete",
    };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let delayedRequest = false;
    let lists = 0;
    await page.route("**/api/materials", async (route) => {
      if (route.request().method() === "POST") {
        return route.fulfill({
          json: { material: processing, code: "already_saved" },
        });
      }
      lists++;
      if (lists === 1) return route.fulfill({ json: { items: [processing] } });
      if (delayed === "list") {
        delayedRequest = true;
        await gate;
      }
      await route.fulfill({
        json: { items: [delayed === "list" ? processing : finished] },
      });
    });
    await page.route("**/api/materials/statuses", async (route) => {
      if (delayed === "statuses") {
        delayedRequest = true;
        await gate;
      }
      try {
        await route.fulfill({
          json: {
            items: [delayed === "statuses" ? processing : finished],
            missing_ids: [],
          },
        });
      } catch {
        // A terminal update can abort a poll already in flight.
      }
    });
    await page.goto("/");
    const card = page.getByRole("article");
    await expect(card).toContainText("Версия №1");
    if (delayed === "statuses")
      await expect.poll(() => delayedRequest).toBe(true);
    await page.getByLabel("Ссылка на статью").fill(processing.original_url);
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect.poll(() => delayedRequest).toBe(true);
    await expect(card).toContainText("Версия №2", { timeout: 10_000 });
    release();
    await expect(
      page.getByRole("status").filter({ hasText: "Загружаем список" }),
    ).toHaveCount(0);
    await page.waitForTimeout(300);
    await expect(card).toContainText("Попытка №2: Завершена");
    await expect(card).toContainText("Версия №2");
    await expect(card).not.toContainText("Обрабатываем…");
    await expect(
      card.getByRole("button", { name: "Повторить", exact: true }),
    ).toHaveCount(0);
  });
}

test("deleting a partial during retry ignores a delayed poll with a replacement copy", async ({
  page,
}) => {
  await account(page);
  const processing = { ...partialCard(), attempt_no: 2, status: "processing" };
  await page.route("**/api/materials", (route) =>
    route.fulfill({ json: { items: [processing] } }),
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let polling = false;
  await page.route("**/api/materials/statuses", async (route) => {
    polling = true;
    await gate;
    try {
      await route.fulfill({
        json: {
          items: [
            {
              ...processing,
              status: "ready",
              published_copy_id: randomUUID(),
              published_attempt_no: 2,
            },
          ],
          missing_ids: [],
        },
      });
    } catch {
      /* Deletion aborts an in-flight poll. */
    }
  });
  await page.route(`**/api/materials/${processing.id}`, (route) =>
    route.fulfill({ status: 204 }),
  );
  await page.goto("/");
  await expect(
    page.getByRole("link", { name: processing.title }),
  ).toBeVisible();
  await expect.poll(() => polling).toBe(true);
  await page.getByRole("button", { name: "Удалить", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Удалить материал", exact: true })
    .click();
  await expect(page.getByRole("article")).toHaveCount(0);
  release();
  await page.waitForTimeout(300);
  await expect(page.getByRole("article")).toHaveCount(0);
});

for (const errorCode of ["storage_failed", "timeout"]) {
  test(`partial UI reconciles conflicts and keeps the copy after ${errorCode}`, async ({
    page,
  }) => {
    await account(page);
    const initial = partialCard();
    let current: ReturnType<typeof partialCard> & { error_code?: string } =
      initial;
    let retries = 0;
    await page.route("**/api/materials", (route) =>
      route.fulfill({ json: { items: [current] } }),
    );
    await page.route("**/retry", (route) => {
      expect(route.request().postDataJSON()).toEqual({
        expected_attempt_no: 1,
      });
      retries++;
      current = { ...initial, attempt_no: 2, status: "processing" };
      return route.fulfill({ status: 409, json: { code: "retry_conflict" } });
    });
    await page.route("**/api/materials/statuses", (route) =>
      route.fulfill({ json: { items: [current], missing_ids: [] } }),
    );
    await page.route(`**/api/materials/${initial.id}`, (route) =>
      route.fulfill({ json: { material: current } }),
    );
    const imageURL = `/api/materials/${initial.id}/resources/1-1`;
    const png = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c636000020000050001a5f645400000000049454e44ae426082",
      "hex",
    );
    await page.route(`**${imageURL}`, (route) =>
      route.fulfill({ contentType: "image/png", body: png }),
    );
    let reads = 0;
    await page.route(`**/api/materials/${initial.id}/content`, (route) => {
      reads++;
      return route.fulfill({
        json: {
          id: initial.published_copy_id,
          attempt_no: 1,
          title: initial.title,
          html: `<p>Прежний текст</p><img src="${imageURL}" alt="Сохранённая иллюстрация">`,
          final_url: initial.original_url,
          quality: "partial",
          material: current,
        },
      });
    });
    const requests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).hostname === "example.com")
        requests.push(request.url());
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Повторить", exact: true }).click();
    const card = page.getByRole("article");
    await expect(card).toContainText("Попытка №2: Обрабатываем…");
    await expect(card).toContainText("Статья сохранена не полностью");
    await expect(
      card.getByRole("button", { name: "Повторить", exact: true }),
    ).toHaveCount(0);
    await card.getByRole("link", { name: initial.title }).click();
    await expect(page.getByRole("article")).toContainText("Прежний текст");
    await expect
      .poll(() =>
        page
          .getByRole("img")
          .evaluate((node) => (node as HTMLImageElement).naturalWidth),
      )
      .toBe(1);
    current = { ...current, status: "error", error_code: errorCode };
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(
      page
        .getByRole("status")
        .filter({ hasText: "Не удалось повторить сохранение" }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Новая версия" }),
    ).toHaveCount(0);
    expect(reads).toBe(1);
    await page.reload();
    await expect(page.getByRole("article")).toContainText("Прежний текст");
    await expect
      .poll(() =>
        page
          .getByRole("img")
          .evaluate((node) => (node as HTMLImageElement).naturalWidth),
      )
      .toBe(1);
    await page.getByRole("link", { name: "К списку статей" }).click();
    await expect(page.getByRole("article")).toContainText(
      "Не удалось повторить сохранение",
    );
    await expect(
      page.getByRole("button", { name: "Повторить", exact: true }),
    ).toBeVisible();
    expect(retries).toBe(1);
    expect(requests).toEqual([]);
  });
}
