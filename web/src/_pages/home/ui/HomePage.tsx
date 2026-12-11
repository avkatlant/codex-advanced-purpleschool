import Link from "next/link";
import { getSession } from "@/shared/api/session";
import { MaterialsList } from "./MaterialsList";
import styles from "./home.module.css";

export async function HomePage() {
  let user;
  try {
    user = await getSession();
  } catch {
    return (
      <main className={styles.main}>
        <h1>Не удалось открыть список</h1>
        <p>Не удалось проверить сессию. Попробуйте ещё раз.</p>
        <form action="/" method="get">
          <button type="submit">Повторить</button>
        </form>
      </main>
    );
  }
  return (
    <main className={styles.main}>
      <h1>Список для чтения</h1>
      {user ? (
        <>
          <p className={styles.account}>Вы вошли как {user.email}</p>
          <MaterialsList />
        </>
      ) : (
        <nav className={styles.actions} aria-label="Аккаунт">
          <Link href="/login">Войти</Link>
          <Link href="/register" className={styles.secondary}>
            Создать аккаунт
          </Link>
        </nav>
      )}
    </main>
  );
}
