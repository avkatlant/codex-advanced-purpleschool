import Link from "next/link";
import type { ReactNode } from "react";
import styles from "./credentials.module.css";

export function CredentialsLayout({ children }: { children: ReactNode }) {
  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <Link className={styles.brand} href="/">
          <span className={styles.brandMark} aria-hidden="true" />
          Список для чтения
        </Link>
        <Link className={styles.homeLink} href="/">
          <span aria-hidden="true">←</span> На главную
        </Link>
      </header>

      <main className={styles.layout}>
        <aside className={styles.intro}>
          <div className={styles.illustration} aria-hidden="true">
            <div className={styles.sheet}>
              <span className={styles.illustrationBookmark} />
              <span className={styles.illustrationLines} />
            </div>
          </div>
          <p>Сохраняйте статьи. Читайте, когда удобно.</p>
        </aside>

        <section className={styles.panel} aria-labelledby="credentials-heading">
          {children}
        </section>
      </main>
    </div>
  );
}
