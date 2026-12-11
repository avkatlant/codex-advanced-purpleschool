export type Material = {
  id: string;
  original_url: string;
  created_at: string;
  attempt_no: number;
  status: string;
  deadline_at: string;
};

export async function loadMaterials(signal?: AbortSignal): Promise<Material[]> {
  const response = await fetch("/api/materials", { cache: "no-store", signal });
  if (!response.ok) throw new Error("List unavailable");
  return (await response.json()).items;
}

export async function saveMaterial(url: string) {
  const response = await fetch("/api/materials", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  const body: { material: Material; code?: string } = await response.json();
  return { ok: response.ok, status: response.status, ...body };
}
