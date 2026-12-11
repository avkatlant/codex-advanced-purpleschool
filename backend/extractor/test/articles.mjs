// Original synthetic fixtures; no third-party article content.
const paragraph = "Статья объясняет безопасное сохранение материалов для чтения. Здесь описаны ограничения, проверка результата и понятные примеры. ".repeat(8);
export const articles = {
  "/article": `<!doctype html><html lang="ru"><head><title>Проверочная статья</title><link rel="stylesheet" href="/forbidden-resource"></head><body><nav>МЕНЮ_САЙТА</nav><article><h1>Проверочная статья</h1><p>${paragraph}</p><h2>Подзаголовок</h2><ul><li>ПУНКТ_СТАТЬИ</li></ul><blockquote>ЦИТАТА_СТАТЬИ</blockquote><pre><code>const sample = 42;</code></pre><p><a href="/relative" onclick="alert(1)">Ссылка статьи</a></p><script>fetch('/forbidden-resource');document.body.textContent='SCRIPT_EXECUTED';</script><script src="/forbidden-resource"></script><style>body{display:none}</style><iframe src="/forbidden-resource"></iframe><p>${paragraph}</p></article><aside>РЕКЛАМА_САЙТА</aside><div id="comments">КОММЕНТАРИЙ_САЙТА</div></body></html>`,
  "/short": "<html><title>Заметка</title><body><article><p>Короткая заметка.</p></article></body></html>",
  "/no-title": "<html><body><article><p>Короткая заметка без заголовка.</p></article></body></html>",
  "/empty": "<html><body><script>alert('hidden')</script><form>Войти</form></body></html>",
  "/catalog": `<html><body><h1>Каталог</h1><ul>${Array.from({length:20},(_,i)=>`<li><a href="/product/${i}">Название товара ${i}</a></li>`).join("")}</ul></body></html>`,
  "/many-nodes": `<html><body><article>${"<span>x</span>".repeat(5000)}</article></body></html>`,
  "/image": `<html><title>Иллюстрация</title><body><article><p>${paragraph}</p><img src="/forbidden-resource"><p>${paragraph}</p></article></body></html>`,
};
for (const length of [24,25]) articles[`/table-${length}`] = `<html><title>Таблица</title><body><h1>Таблица</h1><table><thead><tr><th>D</th><th>A</th><th>B</th></tr></thead><tbody>${Array.from({length:3},()=>`<tr><td>${"x".repeat(length)}</td><td>9000</td><td>8000</td></tr>`).join("")}</tbody></table></body></html>`;

export const attacks = `<p style="color:red" onclick="alert(1)">Безопасный текст</p><script>alert(1)</script><style>body{display:none}</style><form action="https://evil.invalid"><input name="password"></form><iframe src="https://evil.invalid"></iframe><svg><a xlink:href="javascript:alert(1)">bad</a></svg><math><mtext><img src=x onerror=alert(1)></mtext></math><img src="https://evil.invalid/a"><a href="javascript:alert(1)">bad</a><a href="data:text/html,test">data</a><a href="https://example.com/">safe</a><pre><code>x = 1</code></pre>`;
