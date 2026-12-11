import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function signIn(page: Page) {
  const email = `session-${randomUUID()}@example.com`;
  const password = "Session-Test-Pass";
  const registration = await page.request.post("/api/auth/register", {
    data: { email, password },
  });
  expect(registration.status()).toBe(201);
  await page.goto("/login");
  await page.getByLabel("Электронная почта").fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText(`Вы вошли как ${email}`)).toBeVisible();
  return email;
}

test("isolates two accounts and never serves a cached personal page to a guest", async ({
  page,
  browser,
}) => {
  const firstEmail = await signIn(page);
  const response = await page.reload();
  expect(response?.headers()["cache-control"]).toContain("no-store");
  await expect(page.getByText(`Вы вошли как ${firstEmail}`)).toBeVisible();

  const otherContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  try {
    const otherPage = await otherContext.newPage();
    await otherPage.goto(new URL("/", page.url()).href);
    await expect(
      otherPage.getByRole("link", { name: "Войти", exact: true }),
    ).toBeVisible();
    await expect(otherPage.getByText(firstEmail, { exact: false })).toHaveCount(
      0,
    );
    const otherEmail = await signIn(otherPage);
    await expect(otherPage.getByText(firstEmail, { exact: false })).toHaveCount(
      0,
    );
    await page.reload();
    await expect(page.getByText(otherEmail, { exact: false })).toHaveCount(0);
    await expect(page.getByText(`Вы вошли как ${firstEmail}`)).toBeVisible();
  } finally {
    await otherContext.close();
  }
});

test("rejects a forged cookie and returns to the guest page after cookie expiry", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .context()
    .addCookies([{ name: "session", value: "forged-token", url: page.url() }]);
  await page.reload();
  await expect(
    page.getByRole("link", { name: "Войти", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Здесь будут ваши статьи" }),
  ).toHaveCount(0);
  await signIn(page);
  const cookie = (await page.context().cookies()).find(
    (item) => item.name === "session",
  );
  expect(cookie).toBeDefined();
  await page
    .context()
    .addCookies([{ ...cookie!, expires: Math.floor(Date.now() / 1000) - 1 }]);
  await page.reload();
  await expect(
    page.getByRole("link", { name: "Создать аккаунт" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Здесь будут ваши статьи" }),
  ).toHaveCount(0);
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
]) {
  test(`personal empty state at ${viewport.width}×${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await signIn(page);
    await expect(
      page.getByRole("heading", { name: "Здесь будут ваши статьи" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Сохранить", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Список пока пуст.", { exact: false }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `../tmp/playwright/visual/issue-1-${viewport.width}.png`,
      fullPage: true,
    });
  });
}
