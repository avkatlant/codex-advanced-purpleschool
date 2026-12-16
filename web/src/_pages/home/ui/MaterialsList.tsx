"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  deleteMaterial,
  loadMaterials,
  loadStatuses,
  retryMaterial,
  saveMaterial,
  type Material,
} from "../api/materials";
import styles from "./home.module.css";

const processingErrors: Record<string, string> = {
  timeout: "Не удалось обработать статью за 3 минуты.",
  fetch_failed: "Не удалось загрузить статью: соединение с сайтом прервалось.",
  dns_failed: "Не удалось найти сайт по указанному адресу.",
  upstream_error: "Сайт не смог отдать статью.",
  redirect_limit: "Сайт перенаправляет запрос слишком много раз.",
  blocked_address:
    "Загрузка по этому адресу запрещена из соображений безопасности.",
  access_restricted: "Для чтения статьи на сайте нужен вход или подписка.",
  challenge: "Сайт просит подтвердить, что вы не робот.",
  article_not_found: "Не удалось найти статью.",
  unsupported_type: "Этот тип материала пока не поддерживается.",
  html_too_large: "Страница превышает лимит 5 МиБ после распаковки.",
  unsupported_structure: "Структура этой статьи пока не поддерживается.",
  dom_too_large: "Страница слишком сложная для обработки.",
  result_too_large: "Извлечённая статья слишком большая для сохранения.",
};

function latestMaterial(current: Material, updated: Material) {
  if (updated.attempt_no < current.attempt_no) return current;
  // A finished attempt cannot return to processing in a delayed response.
  if (
    updated.attempt_no === current.attempt_no &&
    current.status !== "processing"
  )
    return current;
  return updated;
}

function MaterialCard({
  material,
  onRetry,
  onDelete,
}: {
  material: Material;
  onRetry: (id: string, updated: Material | null) => void;
  onDelete: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const deleting = useRef(false);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  async function remove() {
    if (deleting.current) return;
    deleting.current = true;
    setDeletePending(true);
    setDeleteError("");
    try {
      await deleteMaterial(material.id);
      dialog.current?.close();
      onDelete(material.id);
    } catch (error) {
      setDeleteError(
        error instanceof Error && error.message === "unauthorized"
          ? "Сессия истекла. Войдите снова."
          : "Не удалось подтвердить удаление. Повторите действие.",
      );
    } finally {
      deleting.current = false;
      setDeletePending(false);
    }
  }
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState("");
  const pending = useRef(false);
  async function retry() {
    if (pending.current || material.status === "processing") return;
    pending.current = true;
    setRetrying(true);
    setRetryError("");
    try {
      const updated = await retryMaterial(material);
      onRetry(material.id, updated);
      if (updated && updated.status !== "error") {
        document.getElementById(`material-${material.id}`)?.focus();
      }
    } catch (error) {
      setRetryError(
        error instanceof Error && error.message === "unauthorized"
          ? "Сессия истекла. Войдите снова."
          : "Не удалось получить результат запроса. Повторите действие: лишняя попытка не запустится.",
      );
    } finally {
      pending.current = false;
      setRetrying(false);
    }
  }
  let url: URL | null = null;
  try {
    const parsed = new URL(material.original_url);
    if (
      ["http:", "https:"].includes(parsed.protocol) &&
      parsed.hostname &&
      !parsed.username &&
      !parsed.password
    )
      url = parsed;
  } catch {
    url = null;
  }
  const title =
    material.title ||
    (url
      ? url.host + (url.pathname === "/" ? "" : url.pathname)
      : "Сохранённая ссылка");
  const readable =
    Boolean(material.published_copy_id) || material.status === "ready";
  const processingError = Object.hasOwn(
    processingErrors,
    material.error_code ?? "",
  )
    ? processingErrors[material.error_code!]
    : "Не удалось обработать статью из-за технического сбоя.";
  return (
    <article
      id={`material-${material.id}`}
      className={styles.card}
      tabIndex={-1}
      aria-busy={retrying}
    >
      <h2>
        {readable ? (
          <Link href={`/materials/${material.id}`}>{title}</Link>
        ) : (
          title
        )}
      </h2>
      {readable && (
        <p role="status">
          {material.quality === "partial"
            ? "Статья сохранена не полностью"
            : "Готово к чтению"}
          {material.published_attempt_no &&
            ` · Версия №${material.published_attempt_no}`}
        </p>
      )}
      <p role="status">
        Попытка №{material.attempt_no}:{" "}
        {material.status === "error"
          ? `${readable ? "Не удалось повторить сохранение. " : ""}${processingError}`
          : material.status === "processing"
            ? "Обрабатываем…"
            : "Завершена"}
      </p>
      {(material.status === "error" || material.quality === "partial") &&
        url && (
          <a
            className={styles.original}
            href={material.original_url}
            target="_blank"
            rel="noopener noreferrer"
          >
            Открыть оригинал
          </a>
        )}
      <div className={styles.actions}>
        {(material.status === "error" ||
          (material.status === "ready" && material.quality === "partial")) && (
          <button aria-disabled={retrying} onClick={() => void retry()}>
            {retrying ? "Запускаем…" : "Повторить"}
          </button>
        )}
        <button
          className={styles.secondary}
          onClick={() => {
            setDeleteError("");
            dialog.current?.showModal();
          }}
        >
          Удалить
        </button>
      </div>
      <dialog
        ref={dialog}
        className={styles.confirm}
        aria-labelledby={`delete-title-${material.id}`}
        onCancel={(event) => {
          if (deleting.current) event.preventDefault();
        }}
      >
        <h2 id={`delete-title-${material.id}`}>Удалить материал?</h2>
        <p>{title}</p>
        <p>Карточка и сохранённый текст станут недоступны.</p>
        <div className={styles.actions}>
          <button
            autoFocus
            className={styles.secondary}
            disabled={deletePending}
            onClick={() => dialog.current?.close()}
          >
            Отмена
          </button>
          <button aria-disabled={deletePending} onClick={() => void remove()}>
            {deletePending ? "Удаляем…" : "Удалить материал"}
          </button>
        </div>
        {deleteError && (
          <p role="alert">
            {deleteError}{" "}
            {deleteError.startsWith("Сессия") && (
              <Link href="/login">Войти</Link>
            )}
          </p>
        )}
      </dialog>
      {retryError && (
        <p role="alert">
          {retryError}{" "}
          {retryError.startsWith("Сессия") && <Link href="/login">Войти</Link>}
        </p>
      )}
    </article>
  );
}

export function MaterialsList() {
  const deleted = useRef(new Set<string>());
  const [items, setItems] = useState<Material[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [url, setURL] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const [duplicate, setDuplicate] = useState<Material | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [pollError, setPollError] = useState(false);
  const [pollRetry, setPollRetry] = useState(0);
  function applyDelete(id: string) {
    deleted.current.add(id);
    setItems((current) => current.filter((item) => item.id !== id));
    setDuplicate((current) => (current?.id === id ? null : current));
    requestAnimationFrame(() => input.current?.focus());
  }
  function applyRetry(id: string, updated: Material | null) {
    if (deleted.current.has(id)) return;
    if (!updated) deleted.current.add(id);
    function replace(item: Material | null) {
      if (!item || item.id !== id) return item;
      if (!updated) return null;
      return latestMaterial(item, updated);
    }
    setItems((current) =>
      current.flatMap((item) => {
        const next = replace(item);
        return next ? [next] : [];
      }),
    );
    setDuplicate(replace);
  }
  const targets = (
    duplicate && !items.some((item) => item.id === duplicate.id)
      ? [...items, duplicate]
      : items
  )
    .filter((item) => item.status === "processing")
    .map((item) => item.id)
    .join(",");

  useEffect(() => {
    if (!targets) return;
    const ids = targets.split(",");
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let running: AbortController | null = null;
    async function poll() {
      if (disposed || document.visibilityState !== "visible" || running) return;
      const controller = new AbortController();
      running = controller;
      try {
        const result = await loadStatuses(ids, controller.signal);
        if (disposed || controller.signal.aborted) return;
        result.missing_ids.forEach((id) => deleted.current.add(id));
        const updates = new Map(result.items.map((item) => [item.id, item]));
        setItems((current) =>
          current
            .filter((item) => !deleted.current.has(item.id))
            .map((item) => {
              const updated = updates.get(item.id);
              return updated ? latestMaterial(item, updated) : item;
            }),
        );
        setDuplicate((current) => {
          if (!current || deleted.current.has(current.id)) return null;
          const updated = updates.get(current.id);
          return updated ? latestMaterial(current, updated) : current;
        });
        setPollError(false);
      } catch {
        if (!disposed && !controller.signal.aborted) setPollError(true);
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
    timer = setTimeout(poll, pollRetry ? 0 : 2000);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      disposed = true;
      clearTimeout(timer);
      running?.abort();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, [targets, pollRetry]);

  const load = useCallback((signal?: AbortSignal) => {
    return loadMaterials(signal).then(
      (loaded) => {
        if (!signal?.aborted) {
          setItems((current) =>
            loaded
              .filter((item) => !deleted.current.has(item.id))
              .map((item) => {
                const previous = current.find((entry) => entry.id === item.id);
                return previous ? latestMaterial(previous, item) : item;
              }),
          );
          setLoading(false);
        }
      },
      () => {
        if (!signal?.aborted) {
          setLoadError(true);
          setLoading(false);
        }
      },
    );
  }, []);
  function refresh() {
    setLoading(true);
    setLoadError(false);
    return load();
  }
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const duplicateID = duplicate?.id;
  useEffect(() => {
    if (duplicateID)
      document.getElementById(`material-${duplicateID}`)?.focus();
  }, [duplicateID]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || loading) return;
    setError("");
    setExpired(false);
    setDuplicate(null);
    if (!url.trim()) {
      setError("Введите ссылку на статью.");
      input.current?.focus();
      return;
    }
    submitting.current = true;
    setSaving(true);
    try {
      const result = await saveMaterial(url);
      if (!result.ok) {
        setExpired(result.status === 401);
        setError(
          result.status === 401
            ? "Сессия истекла. Войдите снова."
            : result.code === "invalid_url"
              ? "Проверьте ссылку: нужен адрес HTTP или HTTPS без логина и пароля, со стандартным портом."
              : "Не удалось сохранить ссылку. Попробуйте ещё раз.",
        );
        input.current?.focus();
        return;
      }
      if (deleted.current.has(result.material.id)) return;
      if (result.code === "already_saved") {
        setDuplicate((current) =>
          current?.id === result.material.id
            ? latestMaterial(current, result.material)
            : result.material,
        );
        await refresh();
      } else {
        setItems((current) =>
          [
            result.material,
            ...current.filter((item) => item.id !== result.material.id),
          ].slice(0, 20),
        );
      }
      setURL("");
    } catch {
      setError("Не удалось сохранить ссылку. Попробуйте ещё раз.");
      input.current?.focus();
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return (
    <>
      <form className={styles.save} onSubmit={save} noValidate>
        <label htmlFor="article-url">Ссылка на статью</label>
        <div className={styles.saveRow}>
          <input
            ref={input}
            id="article-url"
            name="url"
            type="url"
            value={url}
            onChange={(event) => setURL(event.target.value)}
            placeholder="https://example.com/article"
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "save-error" : undefined}
          />
          <button type="submit" aria-disabled={saving || loading}>
            {saving ? "Сохраняем…" : "Сохранить"}
          </button>
        </div>
        {error && (
          <p id="save-error" role="alert">
            {error} {expired && <Link href="/login">Войти</Link>}
          </p>
        )}
        <p role="status">
          {duplicate
            ? "Ссылка уже сохранена"
            : saving
              ? "Сохраняем ссылку…"
              : ""}
        </p>
      </form>
      {duplicate && !items.some((item) => item.id === duplicate.id) && (
        <MaterialCard
          material={duplicate}
          onRetry={applyRetry}
          onDelete={applyDelete}
        />
      )}
      {loading ? (
        <p role="status">Загружаем список…</p>
      ) : loadError ? (
        <div role="alert">
          <p>Не удалось загрузить список.</p>
          <button disabled={saving} onClick={() => void refresh()}>
            Повторить загрузку
          </button>
        </div>
      ) : items.length === 0 ? (
        <section className={styles.empty} aria-labelledby="empty-heading">
          <h2 id="empty-heading">Здесь будут ваши статьи</h2>
          <p>
            Список пока пуст. Добавьте ссылку на статью с помощью формы выше.
          </p>
        </section>
      ) : null}
      <div className={styles.cards} aria-label="Сохранённые ссылки">
        {items.map((material) => (
          <MaterialCard
            key={material.id}
            material={material}
            onRetry={applyRetry}
            onDelete={applyDelete}
          />
        ))}
      </div>
      {pollError && (
        <div role="alert">
          <p>
            Не удалось обновить статусы. Текущее состояние обработки неизвестно.
          </p>
          <button onClick={() => setPollRetry((value) => value + 1)}>
            Повторить обновление
          </button>
        </div>
      )}
    </>
  );
}
