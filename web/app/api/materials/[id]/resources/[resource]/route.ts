import { forwardMaterials } from "@/_app/api-routes";

export async function GET(
  request: Request,
  context: RouteContext<"/api/materials/[id]/resources/[resource]">,
) {
  const { id, resource } = await context.params;
  return forwardMaterials(
    request,
    `/${encodeURIComponent(id)}/resources/${encodeURIComponent(resource)}`,
  );
}
