import { forwardMaterials } from "@/_app/api-routes";

export async function GET(
  request: Request,
  context: RouteContext<"/api/materials/[id]/content">,
) {
  const { id } = await context.params;
  return forwardMaterials(request, `/${encodeURIComponent(id)}/content`);
}
