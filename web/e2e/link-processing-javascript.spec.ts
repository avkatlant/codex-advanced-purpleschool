import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function account(page: Page) {
  const data = {
    email: `javascript-${randomUUID()}@example.com`,
    password: "Javascript-Test-Pass",
  };
  expect(
    (await page.request.post("/api/auth/register", { data })).status(),
  ).toBe(201);
  expect((await page.request.post("/api/auth/login", { data })).status()).toBe(
    200,
  );
}

test("@processing @errors saves phased JS text across navigation and reads after real source shutdown", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const admin = process.env.PLAYWRIGHT_SOURCE_ADMIN;
  expect(admin, "use the real isolated worker stack").toBeTruthy();
  await account(page);
  await page.goto("/");
  const path = `/processing/js-delayed/${randomUUID()}`;
  await page.getByLabel("Ссылка на статью").fill(`http://source.test${path}`);
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  const card = page.getByRole("article");
  await expect(card).toHaveCount(1);
  const id = (await card.getAttribute("id"))!.replace("material-", "");
  await page.goto("/login");
  await page.goto("/");
  await expect(page.locator(`#material-${id}`)).toContainText(
    "Готово к чтению",
    { timeout: 20_000 },
  );
  await expect(card).toHaveCount(1);
  const stats = await (await page.request.get(`${admin}/stats`)).json();
  expect(stats[path]).toBe(1);
  const read = await page.request.get(`/api/materials/${id}/content`);
  expect(read.status()).toBe(200);
  const copy = await read.json();
  expect(copy.html).toContain("СТАБИЛЬНЫЙ_ФИНАЛ");
  expect(copy.html).not.toMatch(/<script|Загрузка/);
  expect(copy.final_url).toBe(`http://source.test${path}`);
  expect((await page.request.post(`${admin}/stop`)).status()).toBe(200);
  try {
    await card
      .getByRole("link", { name: "Динамическая статья", exact: true })
      .focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/materials/${id}$`));
    const article = page.getByRole("article", { name: "Сохранённая статья" });
    await expect(article).toContainText("Первый этап текста.");
    await expect(article).toContainText("СТАБИЛЬНЫЙ_ФИНАЛ");
    await page.reload();
    await expect(article).toHaveJSProperty("innerHTML", copy.html);
    expect(await (await page.request.get(`${admin}/stats`)).json()).toEqual(
      stats,
    );
  } finally {
    expect((await page.request.post(`${admin}/start`)).status()).toBe(200);
  }
});

test("@processing @errors dynamic barriers and endless shell keep exact reasons and allow manual recovery in the same card", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const admin = process.env.PLAYWRIGHT_SOURCE_ADMIN;
  expect(admin).toBeTruthy();
  await account(page);
  await page.goto("/");
  for (const [kind, code, message] of [
    ["login", "access_restricted", "нужен вход или подписка"],
    ["subscription", "access_restricted", "нужен вход или подписка"],
    ["challenge", "challenge", "подтвердить, что вы не робот"],
    ["forever", "timeout", "за 3 минуты"],
  ]) {
    const path = `/processing/js-${kind}/${randomUUID()}`;
    await page.getByLabel("Ссылка на статью").fill(`http://source.test${path}`);
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    const card = page.getByRole("article").first();
    await expect(card).toContainText("Обрабатываем…");
    const id = (await card.getAttribute("id"))!.replace("material-", "");
    const saved = await (await page.request.get(`/api/materials/${id}`)).json();
    const deadline = Date.parse(saved.material.deadline_at);
    await expect(card).toContainText(message, { timeout: 180_000 });
    expect(Date.now()).toBeLessThanOrEqual(deadline + 2000);
    await expect(
      card.getByRole("link", { name: "Открыть оригинал" }),
    ).toHaveAttribute("href", `http://source.test${path}`);
    const detail = await (
      await page.request.get(`/api/materials/${id}`)
    ).json();
    expect(detail.material.error_code).toBe(code);
    expect(
      (await page.request.get(`/api/materials/${id}/content`)).status(),
    ).toBe(409);
    expect(
      (await (await page.request.get(`${admin}/stats`)).json())[path],
    ).toBe(1);
    await page.reload();
    const same = page.locator(`#material-${id}`);
    await expect(same).toContainText(message);
    expect(
      (
        await page.request.post(
          `${admin}/recover?path=${encodeURIComponent(path)}`,
        )
      ).status(),
    ).toBe(200);
    await same.getByRole("button", { name: "Повторить", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(same).toContainText("Готово к чтению", { timeout: 20_000 });
    const recovered = await (
      await page.request.get(`/api/materials/${id}/content`)
    ).json();
    expect(recovered.material).toMatchObject({
      id,
      attempt_no: 2,
      published_attempt_no: 2,
    });
    expect(recovered.html).toContain("ПУНКТ_СТАТЬИ");
    expect(recovered.html).not.toMatch(/Подтвердите|<form|<script/);
    expect(
      (await (await page.request.get(`${admin}/stats`)).json())[path],
    ).toBe(2);
  }
});

test("@processing @errors JS partial retry keeps local images through failure and replaces them together", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const admin = process.env.PLAYWRIGHT_SOURCE_ADMIN;
  expect(admin, "use the isolated test/recording stack").toBeTruthy();
  await account(page);
  await page.goto("/");
  const path = `/processing/js-images-retry/ui-${randomUUID()}`;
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
    await release("/js-images-retry");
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
    await release("/js-images-normal", true);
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
    await release("/js-images-normal");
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
    const offline = await stats();
    expect((await page.request.post(`${admin}/stop`)).status()).toBe(200);
    try {
      await reader.reload();
      await expect(article).toHaveJSProperty(
        "innerHTML",
        (await content()).html,
      );
      await expect
        .poll(() =>
          image.evaluate((node) => (node as HTMLImageElement).naturalWidth),
        )
        .toBeGreaterThan(0);
      expect(await stats()).toEqual(offline);
    } finally {
      expect((await page.request.post(`${admin}/start`)).status()).toBe(200);
    }
  } finally {
    // Do not leave the shared worker waiting if an assertion fails mid-retry.
    await page.request.post(
      `${admin}/release?path=${encodeURIComponent(path)}&drop=1`,
    );
    await reader.close();
  }
});

test("@processing @errors JS formatting and missing illustrations expose readable partials", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await account(page);
  for (const kind of [
    "formatted",
    "lazy",
    "srcset",
    "picture",
    "combined",
    "loss",
    "large",
  ]) {
    await page.goto("/");
    const finalPath = `/processing/js-images-${kind}/${randomUUID()}`;
    const sourcePath =
      kind === "formatted"
        ? `/redirect?to=${encodeURIComponent(finalPath)}`
        : finalPath;
    await page
      .getByLabel("Ссылка на статью")
      .fill(`http://source.test${sourcePath}`);
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/materials" &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    const response = await saved;
    expect(response.status()).toBe(201);
    const { material } = await response.json();
    const card = page.locator(`#material-${material.id}`);
    const partial = kind === "loss" || kind === "large";
    await expect(card).toContainText(
      partial ? "Статья сохранена не полностью" : "Готово к чтению",
      { timeout: 20_000 },
    );
    await card.getByRole("link").first().click();
    await expect(page).toHaveURL(new RegExp(`/materials/${material.id}$`));
    const article = page.getByRole("article", { name: "Сохранённая статья" });
    await expect(article).toContainText("Подпись иллюстрации");
    await expect(
      page.getByRole("region", { name: "Неполная копия" }),
    ).toHaveCount(partial ? 1 : 0);
    await expect(article.locator("img")).toHaveCount(kind === "large" ? 0 : 1);
    if (["formatted", "lazy", "srcset", "picture", "combined"].includes(kind)) {
      const resource = await page.request.get(
        (await article.locator("img").getAttribute("src"))!,
      );
      expect(resource.status()).toBe(200);
      const bytes = await resource.body();
      expect(bytes.length).toBe(512);
      expect(bytes[511]).toBe(3);
    }
    if (kind === "formatted") {
      await expect(
        article.getByRole("heading", { name: "Раздел JS" }),
      ).toBeVisible();
      await expect(article.locator("pre code")).toHaveText(
        "const dynamic = 31;",
      );
      await expect(article.getByRole("table")).toContainText("Значение JS");
    }
  }
});
