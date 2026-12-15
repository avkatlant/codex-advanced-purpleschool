import { createHash } from "node:crypto";
import { sanitizeHTML } from "./parse.mjs";

export async function saveImages(parsed, load) {
  const { sources, ...result } = parsed;
  const resources = [];
  const urls = new Set();
  let total = 0;
  let loss = false;
  for (const [index, source] of sources.entries()) {
    if (index >= 100) {
      loss = true;
      continue;
    }
    try {
      const loaded = await load(source.url);
      const bytes = Buffer.from(loaded.body_base64, "base64");
      if (
        !bytes.length ||
        bytes.length > 5242880 ||
        total + bytes.length > 20971520
      ) {
        loss = true;
        continue;
      }
      total += bytes.length;
      urls.add(source.src);
      resources.push({
        id: source.id,
        content_type: loaded.content_type.split(";")[0].trim().toLowerCase(),
        data: loaded.body_base64,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
    } catch {
      loss = true;
    }
  }
  if (sources.length) result.html = sanitizeHTML(result.html, urls);
  if (loss) {
    result.quality = "partial";
    if (!result.diagnostics.includes("structure_loss"))
      result.diagnostics.push("structure_loss");
  }
  return { ...result, resources };
}
