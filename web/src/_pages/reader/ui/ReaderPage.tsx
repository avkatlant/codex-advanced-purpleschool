import Link from "next/link";
import { getSession } from "@/shared/api/session";
import { Reader } from "./Reader";
import styles from "./reader.module.css";

export async function ReaderPage({ id }: { id: string }) {
  let user;
  try {
    user = await getSession();
  } catch {
    return (
      <main className={styles.main}>
        <h1>Не удалось открыть статью</h1>
        <p>Не удалось проверить сессию. Попробуйте ещё раз.</p>
        <form>
          <button type="submit">Повторить</button>
        </form>
        <Link href="/">К списку статей</Link>
      </main>
    );
  }
  if (!user)
    return (
      <main className={styles.main}>
        <h1>Войдите для чтения</h1>
        <Link href="/login">Войти</Link>
      </main>
    );
  return <Reader key={id} id={id} />;
}
