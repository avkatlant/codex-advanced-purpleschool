import type { Metadata } from "next";
import "@/_app/styles/globals.css";

export const metadata: Metadata = {
  title: "Список для чтения",
  description: "Хранилище ссылок на статьи для чтения позже",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ru">
      <body>{children}</body>
    </html>
  );
}
