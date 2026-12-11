import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function account(page: Page) {
  const data = {
    email: `delete-${randomUUID()}@example.com`,
    password: "Delete-Test-Pass",
  };
  expect(
    (await page.request.post("/api/auth/register", { data })).status(),
  ).toBe(201);
  expect((await page.request.post("/api/auth/login", { data })).status()).toBe(
    200,
  );
}
const material = (status = "processing") => ({
  id: randomUUID(),
  original_url: `https://example.com/${"long-path-".repeat(15)}?secret=hidden`,
  created_at: "2026-01-01T00:00:00Z",
  deadline_at: "2026-01-01T00:03:00Z",
  attempt_no: 1,
  status,
  error_code: "upstream_error",
});

test("delete confirmation supports keyboard, cancellation, errors and confirmed success", async ({
  page,
}) => {
  await account(page);
  const card = material("error");
  await page.route("**/api/materials", (route) =>
    route.fulfill({ json: { items: [card] } }),
  );
  let requests = 0;
  let status = 502;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/api/materials/${card.id}`, async (route) => {
    requests++;
    if (status === 204) await gate;
    await route.fulfill({
      status,
      ...(status === 204 ? {} : { json: { code: "unavailable" } }),
    });
  });
  await page.goto("/");
  const remove = page.getByRole("button", { name: "Удалить", exact: true });
  const dialog = page.getByRole("dialog");
  const cancel = dialog.getByRole("button", { name: "Отмена" });
  const confirm = dialog.getByRole("button", {
    name: /^(Удалить материал|Удаляем…)$/,
  });
  for (const [width, height] of [
    [390, 844],
    [768, 1024],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await remove.focus();
    await page.keyboard.press("Enter");
    await expect(cancel).toBeFocused();
    expect(
      await cancel.evaluate((el) => getComputedStyle(el).outlineStyle),
    ).not.toBe("none");
    for (const button of [cancel, confirm])
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `../tmp/playwright/visual/issue-9-confirm-${width}.png`,
      fullPage: true,
    });
    await page.keyboard.press("Tab");
    await expect(confirm).toBeFocused();
    await remove.focus();
    await expect(confirm).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(remove).toBeFocused();
  }
  expect(requests).toBe(0);
  await remove.click();
  await cancel.click();
  expect(requests).toBe(0);
  await remove.click();
  await confirm.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Не удалось подтвердить удаление",
  );
  await page.screenshot({
    path: "../tmp/playwright/visual/issue-9-delete-error.png",
    fullPage: true,
  });
  await expect(page.getByRole("article")).toHaveCount(1);
  status = 204;
  await confirm.focus();
  await page.keyboard.press("Enter");
  await expect(confirm).toHaveText("Удаляем…");
  await page.keyboard.press("Enter");
  expect(requests).toBe(2);
  await expect(page.getByRole("article")).toHaveCount(1);
  release();
  await expect(page.getByRole("article")).toHaveCount(0);
  await expect(page.getByLabel("Ссылка на статью")).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Здесь будут ваши статьи" }),
  ).toBeVisible();
});

for (const pending of ["statuses", "retry"]) {
  test(`late ${pending} response cannot restore a deleted card`, async ({
    page,
  }) => {
    await account(page);
    const card = material(pending === "retry" ? "error" : "processing");
    await page.route("**/api/materials", (route) =>
      route.fulfill({ json: { items: [card] } }),
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = false;
    await page.route(`**/${pending}`, async (route) => {
      started = true;
      await gate;
      try {
        await route.fulfill({
          status: pending === "retry" ? 202 : 200,
          json:
            pending === "retry"
              ? { material: { ...card, attempt_no: 2, status: "processing" } }
              : { items: [{ ...card, status: "ready" }], missing_ids: [] },
        });
      } catch {
        /* Poll may be aborted after deletion. */
      }
    });
    await page.route(`**/api/materials/${card.id}`, (route) =>
      route.fulfill({ status: 204 }),
    );
    await page.goto("/");
    if (pending === "retry")
      await page
        .getByRole("button", { name: "Повторить", exact: true })
        .click();
    await expect.poll(() => started).toBe(true);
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
}

test("@processing @errors deletion blocks late publication and resaving creates an independent card", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const admin = process.env.PLAYWRIGHT_SOURCE_ADMIN;
  expect(admin, "use the isolated test/recording stack").toBeTruthy();
  await account(page);
  await page.goto("/");
  const path = `/processing/hold/delete-${randomUUID()}`;
  const url = `http://source.test${path}`;
  const save = async (link: string) => {
    await page.getByLabel("Ссылка на статью").fill(link);
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  };
  const stats = async () =>
    (await (await page.request.get(`${admin}/stats`)).json())[path] ?? 0;
  await save(url);
  await expect.poll(stats).toBe(1);
  const first = (await (await page.request.get("/api/materials")).json())
    .items[0];
  expect(
    (
      await page.request.delete(`/api/materials/${first.id}`, {
        headers: { Origin: "https://attacker.example" },
      })
    ).status(),
  ).toBe(403);
  const foreign = await page
    .context()
    .browser()!
    .newContext({ baseURL: page.url() });
  const other = await foreign.newPage();
  await account(other);
  expect(
    (
      await other.request.delete(`/api/materials/${first.id}`, {
        headers: { Origin: new URL(page.url()).origin },
      })
    ).status(),
  ).toBe(404);
  await foreign.close();
  const remove = async (id: string) => {
    await page
      .locator(`#material-${id}`)
      .getByRole("button", { name: "Удалить", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Удалить материал", exact: true })
      .click();
    await expect(page.locator(`#material-${id}`)).toHaveCount(0);
    expect(
      (
        await page.request.delete(`/api/materials/${id}`, {
          headers: { Origin: new URL(page.url()).origin },
        })
      ).status(),
    ).toBe(204);
    await page.goto(`/materials/${id}`);
    await expect(
      page.getByRole("heading", { name: "Статья недоступна" }),
    ).toBeVisible();
    await expect(page.getByRole("article")).toHaveCount(0);
    await page.goto("/");
    expect(
      (await page.request.get(`/api/materials/${id}/content`)).status(),
    ).toBe(404);
  };
  await remove(first.id);
  expect(
    (
      await page.request.post(
        `${admin}/release?path=${encodeURIComponent(path)}`,
      )
    ).ok(),
  ).toBe(true);
  await save(url);
  await expect.poll(stats).toBe(2);
  const fresh = (await (await page.request.get("/api/materials")).json())
    .items[0];
  expect(fresh.id).not.toBe(first.id);
  expect(fresh.attempt_no).toBe(1);
  expect(
    (
      await page.request.post(
        `${admin}/release?path=${encodeURIComponent(path)}`,
      )
    ).ok(),
  ).toBe(true);
  const article = page.locator(`#material-${fresh.id}`);
  await expect(article).toContainText("Готово к чтению", { timeout: 15_000 });
  await expect(page.locator(`#material-${first.id}`)).toHaveCount(0);
  await article.getByRole("link").click();
  await expect(page.getByRole("article")).toContainText("ПУНКТ_СТАТЬИ");
  await page.goto("/");
  await remove(fresh.id);
  await save(`http://source.test/processing/fail/delete-error-${randomUUID()}`);
  await expect(page.getByRole("article")).toContainText(
    "Сайт не смог отдать статью",
    { timeout: 15_000 },
  );
  const failed = (await (await page.request.get("/api/materials")).json())
    .items[0];
  await remove(failed.id);
  await expect(page.getByRole("article")).toHaveCount(0);
});
