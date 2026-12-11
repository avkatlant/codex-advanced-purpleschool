import { forwardMaterials } from "@/_app/api-routes";

export async function POST(
  request: Request,
  context: RouteContext<"/api/materials/[id]/retry">,
) {
  const { id } = await context.params;
  return forwardMaterials(request, `/${encodeURIComponent(id)}/retry`);
}
