import Link from "next/link";
import { getSession } from "@/shared/api/session";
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
          <section className={styles.empty} aria-labelledby="empty-heading">
            <h2 id="empty-heading">Здесь будут ваши статьи</h2>
            <p>
              Список пока пуст. Здесь будут храниться ссылки на статьи, которые
              вы сохраните для чтения позже.
            </p>
          </section>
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
