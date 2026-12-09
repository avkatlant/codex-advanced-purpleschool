import Link from "next/link";
import styles from "./home.module.css";

export function HomePage() {
  return (
    <main className={styles.main}>
      <h1>Список для чтения</h1>
      <nav className={styles.actions} aria-label="Аккаунт">
        <Link href="/login">Войти</Link>
        <Link href="/register" className={styles.secondary}>
          Создать аккаунт
        </Link>
      </nav>
    </main>
  );
}
