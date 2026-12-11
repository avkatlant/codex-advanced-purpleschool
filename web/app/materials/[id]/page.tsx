import { ReaderPage } from "@/_pages/reader";

export default async function Page({ params }: PageProps<"/materials/[id]">) {
  const { id } = await params;
  return <ReaderPage id={id} />;
}
