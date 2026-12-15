export type Material = {
  id: string;
  original_url: string;
  created_at: string;
  attempt_no: number;
  status: string;
  deadline_at: string;
  title?: string;
  quality?: "complete" | "partial";
  published_copy_id?: string;
  published_attempt_no?: number;
  error_code?: string;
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

export async function retryMaterial(material: Material) {
  const response = await fetch(
    `/api/materials/${encodeURIComponent(material.id)}/retry`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expected_attempt_no: material.attempt_no }),
    },
  );
  if (response.status === 409) {
    const result = await loadStatuses(
      [material.id],
      new AbortController().signal,
    );
    return result.items[0] ?? null;
  }
  if (!response.ok)
    throw new Error(
      response.status === 401 ? "unauthorized" : "Retry unavailable",
    );
  return (await response.json()).material as Material;
}

export async function loadStatuses(
  ids: string[],
  signal: AbortSignal,
): Promise<{
  items: Material[];
  missing_ids: string[];
}> {
  const response = await fetch("/api/materials/statuses", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error("Statuses unavailable");
  return response.json();
}

export async function deleteMaterial(id: string) {
  const response = await fetch(`/api/materials/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (response.status !== 204)
    throw new Error(
      response.status === 401 ? "unauthorized" : "Delete unavailable",
    );
}
