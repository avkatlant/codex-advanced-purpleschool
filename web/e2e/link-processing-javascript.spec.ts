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
