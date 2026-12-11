import { forwardMaterials } from "@/_app/api-routes";

export function GET(request: Request) {
  return forwardMaterials(request);
}

export function POST(request: Request) {
  return forwardMaterials(request);
}
