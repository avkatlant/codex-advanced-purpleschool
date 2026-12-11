import { forwardMaterials } from "@/_app/api-routes";

export function POST(request: Request) {
  return forwardMaterials(request, "/statuses");
}
