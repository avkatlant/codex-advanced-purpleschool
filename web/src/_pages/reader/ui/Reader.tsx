"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import styles from "./reader.module.css";

type Copy = {
  id: string;
  attempt_no: number;
  title: string;
  html: string;
  final_url: string;
  quality?: "complete" | "partial";
  material: {
    attempt_no: number;
    status: string;
    error_code?: string;
    published_copy_id?: string;
  };
};

export function Reader({ id }: { id: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [copy, setCopy] = useState<Copy | null>(null);
  const [material, setMaterial] = useState<Copy["material"] | null>(null);
  const [pollError, setPollError] = useState(false);
  const [status, setStatus] = useState(0);
  const [requestNo, setRequestNo] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/materials/${encodeURIComponent(id)}/content`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          if (!controller.signal.aborted) setStatus(response.status);
          return;
        }
        const body = await response.json();
        if (!controller.signal.aborted) {
          setCopy(body);
          setMaterial(body.material);
          setPollError(false);
          setStatus(200);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus(502);
      });
    return () => controller.abort();
  }, [id, requestNo]);

  const version = copy?.id;
  useEffect(() => {
    if (!version || status !== 200) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let running: AbortController | null = null;
    async function poll() {
      if (disposed || document.visibilityState !== "visible" || running) return;
      const controller = new AbortController();
      running = controller;
      try {
        const response = await fetch(
          `/api/materials/${encodeURIComponent(id)}`,
          {
            cache: "no-store",
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted || disposed) return;
        if (response.status === 404 || response.status === 401) {
          setStatus(response.status);
          return;
        }
        if (!response.ok) throw new Error("Version unavailable");
        const body = await response.json();
        if (!controller.signal.aborted && !disposed) {
          setMaterial(body.material);
          setPollError(false);
        }
      } catch {
        if (!controller.signal.aborted && !disposed) setPollError(true);
      } finally {
        running = null;
        if (!disposed && document.visibilityState === "visible") {
          timer = setTimeout(poll, controller.signal.aborted ? 0 : 2000);
        }
      }
    }
    function wake() {
      clearTimeout(timer);
      if (document.visibilityState !== "visible") running?.abort();
      else void poll();
    }
    timer = setTimeout(poll, 2000);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      disposed = true;
      clearTimeout(timer);
      running?.abort();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, [id, version, status]);

  useEffect(() => {
    if (status !== 0) heading.current?.focus();
  }, [status]);

  function retry() {
    setStatus(0);
    setRequestNo((value) => value + 1);
  }
  let original: string | undefined;
  try {
    const parsed = new URL(copy?.final_url ?? "");
    if (
      ["http:", "https:"].includes(parsed.protocol) &&
      !parsed.username &&
      !parsed.password
    )
      original = parsed.href;
  } catch {
    /* No unsafe original link is rendered. */
  }
  return (
    <main className={styles.main}>
      <nav aria-label="Чтение">
        <Link href="/">К списку статей</Link>
      </nav>
      {status === 0 ? (
        <p role="status">Загружаем статью…</p>
      ) : status === 200 && copy ? (
        <>
          <h1 ref={heading} tabIndex={-1}>
            {copy.title ||
              new URL(copy.final_url).host + new URL(copy.final_url).pathname}
          </h1>
          <p>Версия №{copy.attempt_no}</p>
          {material?.status === "processing" && (
            <p role="status">
              Попытка №{material.attempt_no}: Обрабатываем… Доступна прежняя
              копия.
            </p>
          )}
          {material?.status === "error" && (
            <p role="status">
              Не удалось повторить сохранение (попытка №{material.attempt_no}).
              {material.error_code === "timeout" &&
                " Истёк срок обработки — 3 минуты."}{" "}
              Прежняя копия доступна. Повторить сохранение можно в списке
              статей.
            </p>
          )}
          {material?.published_copy_id &&
            material.published_copy_id !== copy.id && (
              <section className={styles.warning} aria-label="Новая версия">
                <p role="status">Доступна новая версия статьи.</p>
                <button onClick={retry}>Обновить материал</button>
              </section>
            )}
          {pollError && (
            <p role="status">
              Не удалось проверить версию. Показываем загруженную копию;
              проверка повторится автоматически.
            </p>
          )}
          {copy.quality === "partial" && (
            <section className={styles.warning} aria-label="Неполная копия">
              <p role="status">
                <strong>Статья сохранена не полностью</strong>
              </p>
              <p>
                Доступный текст можно читать. Часть содержимого могла не
                сохраниться.
              </p>
              {original && (
                <a href={original} target="_blank" rel="noopener noreferrer">
                  Открыть оригинал
                </a>
              )}
            </section>
          )}
          {/* Only the unchanged, server-sanitized saved copy enters this boundary. */}
          <article
            className={styles.content}
            aria-label="Сохранённая статья"
            dangerouslySetInnerHTML={{ __html: copy.html }}
          />
        </>
      ) : (
        <section role="alert">
          <h1 ref={heading} tabIndex={-1}>
            {status === 404
              ? "Статья недоступна"
              : status === 409
                ? "Статья ещё не готова"
                : status === 401
                  ? "Сессия истекла"
                  : "Не удалось загрузить статью"}
          </h1>
          <p>
            {status === 404
              ? "Статья не найдена или доступ к ней закрыт."
              : status === 409
                ? "Сохранённой копии пока нет. Повторите получение позже или проверьте статус в списке."
                : status === 401
                  ? "Войдите снова, чтобы прочитать сохранённую копию."
                  : "Не удалось получить сохранённую копию. Попробуйте ещё раз."}
          </p>
          {status === 401 ? (
            <Link href="/login">Войти</Link>
          ) : (
            <button onClick={retry}>Повторить получение</button>
          )}
        </section>
      )}
    </main>
  );
}
