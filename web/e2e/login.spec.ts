import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

const endpoint = "/api/auth/login";
const password = " пароль🙂 ";
const credentialsError =
  "Неверная электронная почта или пароль. Проверьте данные и попробуйте ещё раз.";

function loginForm(page: Page) {
  return {
    email: page.getByLabel("Электронная почта"),
    password: page.getByLabel("Пароль", { exact: true }),
    submit: page.getByRole("button", { name: "Войти", exact: true }),
  };
}

test("signs in through the Go API and stores the HTTP-only session across navigation", async ({
  page,
}) => {
  const email = `e2e-login-${randomUUID()}@example.com`;
  const registration = await page.request.post("/api/auth/register", {
    data: { email, password },
  });
  expect(registration.status()).toBe(201);
  const registeredUser = await registration.json();
  let loginBody: unknown;
  await page.route(`**${endpoint}`, async (route) => {
    const response = await route.fetch();
    loginBody = await response.json();
    await route.fulfill({ response });
  });

  await page.goto("/");
  await page.getByRole("link", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);

  const form = loginForm(page);
  await form.email.fill(` ${email.toUpperCase()} `);
  await form.password.fill(password);
  const signedIn = page.waitForResponse((response) =>
    response.url().endsWith(endpoint),
  );
  await form.password.press("Enter");

  const response = await signedIn;
  expect(response.status()).toBe(200);
  expect(loginBody).toEqual(registeredUser);
  expect(await response.headerValue("cache-control")).toBe("no-store");
  await expect(page).toHaveURL(/\/$/);
  await expect(
    page.getByRole("heading", { name: "Список для чтения" }),
  ).toBeVisible();
  await expect(page.getByText(`Вы вошли как ${email}`)).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Здесь будут ваши статьи" }),
  ).toBeVisible();
  await page.reload();
  const cookies = await page.context().cookies(page.url());
  expect(cookies.find((cookie) => cookie.name === "session")).toMatchObject({
    value: expect.any(String),
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
  });
  expect(await page.evaluate(() => document.cookie)).not.toContain("session=");
});

test("validates the form and keeps account errors generic", async ({
  page,
}) => {
  const email = `e2e-login-${randomUUID()}@example.com`;
  const registration = await page.request.post("/api/auth/register", {
    data: { email, password },
  });
  expect(registration.status()).toBe(201);
  await page.goto("/login");

  const form = loginForm(page);
  await expect(form.email).toHaveAttribute("autocomplete", "username");
  await expect(form.password).toHaveAttribute(
    "autocomplete",
    "current-password",
  );
  await form.submit.click();
  await expect(form.email).toBeFocused();
  await form.email.fill("not-an-email");
  await form.submit.click();
  await expect(form.password).toBeFocused();

  await form.password.fill("wrong");
  await page.getByRole("button", { name: "Показать" }).click();
  await expect(form.password).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Скрыть" }).click();
  await expect(form.password).toHaveAttribute("type", "password");

  const badEmail = page.waitForResponse((response) =>
    response.url().endsWith(endpoint),
  );
  await form.submit.click();
  expect((await badEmail).status()).toBe(400);
  await expect(
    page.getByText("Проверьте адрес электронной почты."),
  ).toBeVisible();
  await expect(form.email).toBeFocused();

  for (const address of [email, `unknown-${email}`]) {
    await form.email.fill(address);
    const rejected = page.waitForResponse((response) =>
      response.url().endsWith(endpoint),
    );
    await form.submit.click();
    const response = await rejected;
    expect(response.status()).toBe(401);
    expect(await response.json()).toEqual({ code: "invalid_credentials" });
    await expect(page.getByText(credentialsError)).toBeFocused();
    await expect(form.email).toHaveValue(address);
    await expect(form.password).toHaveValue("wrong");
  }
  expect(
    (await page.context().cookies()).some(
      (cookie) => cookie.name === "session",
    ),
  ).toBe(false);
});

test("shows a mobile network error and keeps keyboard focus during retry", async ({
  page,
}) => {
  const email = "e2e-login-retry@example.com";
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/login");
  const form = loginForm(page);
  await page.route(`**${endpoint}`, (route) => route.abort(), { times: 1 });
  await form.email.fill(email);
  await form.password.fill(password);
  await form.submit.click();

  const error = page.getByText(
    "Не удалось войти. Попробуйте ещё раз чуть позже.",
  );
  await expect(error).toBeFocused();
  await expect(error).toBeInViewport({ ratio: 1 });
  await expect(form.submit).toBeInViewport({ ratio: 0.99 });
  await expect(form.password).toHaveValue(password);

  const gate = Promise.withResolvers<void>();
  let submissions = 0;
  await page.route(`**${endpoint}`, async (route) => {
    submissions++;
    await gate.promise;
    await route.fulfill({ status: 401, json: { code: "invalid_credentials" } });
  });

  try {
    await page.keyboard.press("Tab");
    await expect(form.submit).toBeFocused();
    await page.keyboard.press("Enter");
    const pending = page.getByRole("button", { name: "Входим…" });
    await expect(pending).toBeFocused();
    await expect(pending).toBeDisabled();
    await expect(page.getByRole("status")).toHaveText("Входим…");
    await page.keyboard.press("Enter");
  } finally {
    gate.resolve();
  }

  await expect(page.getByText(credentialsError)).toBeFocused();
  expect(submissions).toBe(1);
});

test("links to registration and back to login", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Зарегистрироваться" }).click();
  await expect(page).toHaveURL(/\/register$/);
  await page.getByRole("link", { name: "Войти", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Войти в аккаунт" }),
  ).toBeVisible();
});

for (const viewport of [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 801, height: 900 },
  { width: 1440, height: 900 },
]) {
  test(`reflows the login form at ${viewport.width}×${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/login");
    const form = loginForm(page);
    await expect(form.email).toBeVisible();
    await expect(form.password).toBeVisible();
    await expect(form.email).toHaveCSS("border-radius", "0px");
    await expect(form.submit).toBeVisible();
    await form.submit.scrollIntoViewIfNeeded();
    await expect(form.submit).toBeInViewport({ ratio: 0.99 });
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });
}
