import type { Metadata } from "next";
import { connection } from "next/server";
import "@/_app/styles/globals.css";

export const metadata: Metadata = {
  title: "Список для чтения",
  description: "Хранилище ссылок на статьи для чтения позже",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // CSP nonces require fresh framework scripts on every document request.
  await connection();
  return (
    <html lang="ru">
      <body>{children}</body>
    </html>
  );
}
