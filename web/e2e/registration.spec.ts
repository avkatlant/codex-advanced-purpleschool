import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

const endpoint = "/api/auth/register";
const password = "пароль🙂🙂";

function registrationForm(page: Page) {
  return {
    email: page.getByLabel("Электронная почта"),
    password: page.getByLabel("Пароль", { exact: true }),
    submit: page.getByRole("button", { name: "Зарегистрироваться" }),
  };
}

test("registers through the Go API and shows an error on duplicate email", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Создать аккаунт" }).click();
  await expect(page).toHaveURL(/\/register$/);

  const email = `e2e-registration-${randomUUID()}@example.com`;
  const form = registrationForm(page);
  await form.email.fill(` ${email.toUpperCase()} `);
  await form.password.fill(password);

  const created = page.waitForResponse((response) =>
    response.url().endsWith(endpoint),
  );
  await form.password.press("Enter");
  expect((await created).status()).toBe(201);
  const confirmation = page.getByRole("heading", { name: "Аккаунт создан" });
  await expect(confirmation).toBeFocused();
  await expect(confirmation).toHaveAccessibleDescription(
    `Вы зарегистрировались с адресом ${email}.`,
  );
  await expect(form.password).toHaveCount(0);

  await page
    .getByRole("main")
    .getByRole("link", { name: "На главную" })
    .click();
  await page.getByRole("link", { name: "Создать аккаунт" }).click();
  await form.email.fill(email);
  await form.password.fill(password);

  const conflict = page.waitForResponse((response) =>
    response.url().endsWith(endpoint),
  );
  await form.submit.click();
  expect((await conflict).status()).toBe(409);
  await expect(page.getByText("Этот адрес уже зарегистрирован.")).toBeVisible();
  await expect(form.email).toHaveAttribute("aria-invalid", "true");
  await expect(form.email).toBeFocused();
});

test("validates fields and lets the user show and hide the password", async ({
  page,
}) => {
  await page.goto("/register");
  const form = registrationForm(page);

  await form.submit.click();
  await expect(form.email).toBeFocused();
  await form.email.fill("invalid-address");
  await form.submit.click();
  await expect(form.password).toBeFocused();

  await form.password.fill("пароль🙂");
  await page.getByRole("button", { name: "Показать" }).click();
  await expect(form.password).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Скрыть" }).click();
  await expect(form.password).toHaveAttribute("type", "password");
  await form.submit.click();
  await expect(page.getByText("Введите минимум 8 символов.")).toBeVisible();
  await expect(form.password).toHaveAttribute("aria-invalid", "true");
  await expect(form.password).toBeFocused();

  await form.password.fill(password);
  const rejected = page.waitForResponse((response) =>
    response.url().endsWith(endpoint),
  );
  await form.submit.click();
  expect((await rejected).status()).toBe(400);
  const emailError = page.getByText("Проверьте адрес электронной почты.");
  await expect(emailError).toBeVisible();
  await expect(form.email).toHaveAttribute("aria-invalid", "true");
  await expect(form.email).toBeFocused();

  await form.password.fill("short");
  await expect(emailError).toBeVisible();
  await form.submit.click();
  const passwordError = page.getByText("Введите минимум 8 символов.");
  await expect(passwordError).toBeVisible();
  await expect(emailError).toBeVisible();

  await form.email.fill("reader@example.com");
  await expect(emailError).toHaveCount(0);
  await expect(form.email).not.toHaveAttribute("aria-invalid");
  await expect(passwordError).toBeVisible();
});

test("focuses a visible network error on mobile and preserves keyboard focus while retrying", async ({
  page,
}) => {
  const email = "e2e-retry@example.com";
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/register");
  const form = registrationForm(page);
  await page.route(`**${endpoint}`, (route) => route.abort(), { times: 1 });
  await form.email.fill(email);
  await form.password.fill(password);
  await form.submit.click();

  const error = page.getByText(
    "Не удалось создать аккаунт. Попробуйте ещё раз чуть позже.",
  );
  await expect(error).toBeFocused();
  await expect(error).toBeInViewport({ ratio: 1 });
  await expect(form.submit).toBeInViewport({ ratio: 0.99 });
  const errorBox = await error.boundingBox();
  const submitBox = await form.submit.boundingBox();
  expect(errorBox!.y + errorBox!.height).toBeLessThan(submitBox!.y);
  await expect(form.email).toHaveValue(email);
  await expect(form.password).toHaveValue(password);

  const response = Promise.withResolvers<void>();
  let submissions = 0;
  await page.route(`**${endpoint}`, async (route) => {
    submissions++;
    await response.promise;
    await route.fulfill({
      status: 201,
      json: { id: "test-registration", email },
    });
  });

  try {
    await page.keyboard.press("Tab");
    await expect(form.submit).toBeFocused();
    await page.keyboard.press("Enter");
    const pending = page.getByRole("button", { name: "Создаём аккаунт…" });
    await expect(pending).toBeDisabled();
    await expect(pending).toBeFocused();
    await expect(page.getByRole("status")).toHaveText("Создаём аккаунт…");
    await expect(form.email).toHaveAttribute("readonly", "");
    await expect(form.password).toHaveAttribute("readonly", "");
    await page.keyboard.press("Enter");
  } finally {
    response.resolve();
  }

  await expect(
    page.getByRole("heading", { name: "Аккаунт создан" }),
  ).toBeFocused();
  expect(submissions).toBe(1);
});

for (const viewport of [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 800, height: 900 },
  { width: 801, height: 900 },
  { width: 1440, height: 900 },
]) {
  test(`keeps the form usable at ${viewport.width}×${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/register");
    const form = registrationForm(page);

    await expect(
      page.getByRole("heading", { name: "Создать аккаунт" }),
    ).toBeVisible();
    await expect(form.email).toBeVisible();
    await expect(form.password).toBeVisible();
    await expect(form.submit).toBeVisible();
    await expect(form.email).toHaveCSS("border-radius", "0px");

    const { contentWidth, viewportWidth } = await page.evaluate(() => ({
      contentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
    }));
    expect(contentWidth).toBeLessThanOrEqual(viewportWidth);
    await form.submit.scrollIntoViewIfNeeded();
    await expect(form.submit).toBeInViewport({ ratio: 1 });
  });
}
