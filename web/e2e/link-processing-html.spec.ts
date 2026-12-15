import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

// Includes non-article failures, so runs with the errors group before the
// basic processing test shuts down both real source listeners.
test("@processing @errors formatted HTML, partial warnings and non-articles across viewports", async ({
  page,
}) => {
  test.setTimeout(180_000);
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
      ).toHaveCount(0);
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
  for (const kind of [
    "login",
    "subscription",
    "challenge",
    "home",
    "catalog",
    "publications",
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
      .toBe("article_not_found");
    await page.goto("/");
    await expect(page.locator(`#material-${material.id}`)).toContainText(
      "Не удалось найти статью.",
    );
    expect(
      (
        await page.request.get(`/api/materials/${material.id}/content`)
      ).status(),
    ).toBe(409);
  }
});
