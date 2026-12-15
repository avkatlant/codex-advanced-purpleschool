import { test } from "node:test";
import assert from "node:assert/strict";
import { saveImages } from "../images.mjs";

const prefix =
  "/api/materials/0c2812a6-c041-45d2-8cf0-a0af6149b950/resources/1-";
test("resource limits accept exactly 100 objects and 20 MiB, one extra object/byte is partial", async () => {
  for (const [sizes, expected] of [
    [Array(100).fill(512), 100],
    [Array(101).fill(512), 100],
    [Array(4).fill(5242880), 4],
    [[5242880, 5242880, 5242880, 5242369, 512], 4],
  ]) {
    let calls = 0;
    const parsed = {
      html: sizes
        .map((_, i) => `<img src="${prefix}${i + 1}" alt="alt">`)
        .join(""),
      quality: "complete",
      diagnostics: [],
      sources: sizes.map((_, i) => ({
        id: `1-${i + 1}`,
        url: "http://source.test/" + i,
        src: prefix + (i + 1),
      })),
    };
    const result = await saveImages(parsed, async () => ({
      content_type: "image/png",
      body_base64: Buffer.alloc(sizes[calls++]).toString("base64"),
    }));
    assert.equal(result.resources.length, expected);
    assert.equal(
      result.quality,
      expected === sizes.length ? "complete" : "partial",
    );
    assert.equal(calls, Math.min(sizes.length, 100));
    assert.doesNotMatch(result.html, /https?:|srcset|data-src/);
    assert.equal(result.sources, undefined);
  }
});
