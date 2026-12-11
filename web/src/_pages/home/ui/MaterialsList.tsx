"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { loadMaterials, saveMaterial, type Material } from "../api/materials";
import styles from "./home.module.css";

function MaterialCard({ material }: { material: Material }) {
  const url = new URL(material.original_url);
  return (
    <article
      id={`material-${material.id}`}
      className={styles.card}
      tabIndex={-1}
    >
      <h2>
        {url.host}
        {url.pathname === "/" ? "" : url.pathname}
      </h2>
      <p>Обрабатываем…</p>
    </article>
  );
}

export function MaterialsList() {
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

  const load = useCallback((signal?: AbortSignal) => {
    return loadMaterials(signal).then(
      (loaded) => {
        if (!signal?.aborted) {
          setItems(loaded);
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

  useEffect(() => {
    if (duplicate) document.getElementById(`material-${duplicate.id}`)?.focus();
  }, [duplicate, items]);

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
      if (result.code === "already_saved") {
        setDuplicate(result.material);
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
        <MaterialCard material={duplicate} />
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
          <MaterialCard key={material.id} material={material} />
        ))}
      </div>
    </>
  );
}
