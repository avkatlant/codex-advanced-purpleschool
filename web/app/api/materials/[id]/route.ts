import { forwardMaterials } from "@/_app/api-routes";

export async function GET(
  request: Request,
  context: RouteContext<"/api/materials/[id]">,
) {
  const { id } = await context.params;
  return forwardMaterials(request, `/${encodeURIComponent(id)}`);
}

export async function DELETE(
  request: Request,
  context: RouteContext<"/api/materials/[id]">,
) {
  const { id } = await context.params;
  return forwardMaterials(request, `/${encodeURIComponent(id)}`);
}
