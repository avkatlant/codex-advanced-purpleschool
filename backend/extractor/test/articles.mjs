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
// A single trusted article surrounds the tables; unrelated site tables stay outside.
for (const length of [24,25,200]) articles[`/table-${length}`] = `<html><title>Таблица ${length}</title><body><table><tr><td>ПОСТОРОННЯЯ_ТАБЛИЦА</td></tr></table><article><h1>Таблица ${length}</h1><p>${paragraph}</p><h2>Данные</h2><table><caption>Измерения</caption><thead><tr><th scope="col">Строка</th><th>D</th><th>A</th><th>B</th>${length === 200 ? "<th>Дополнение</th>".repeat(8) : ""}</tr></thead><tbody>${Array.from({length:3},(_,i)=>`<tr><th scope="row">${i+1}</th><td>${"x".repeat(length)}<ul><li>Вложенный пункт</li></ul></td><td>9000</td><td>8000</td>${length === 200 ? "<td>Широкая таблица</td>".repeat(8) : ""}</tr>`).join("")}</tbody></table><p>После таблицы.</p></article></body></html>`;
// Preserve the original table-only 24/25 regression from phase 1 as well.
for (const length of [24,25]) articles[`/bare-table-${length}`] = `<html><title>Таблица</title><body><h1>Таблица</h1><table><thead><tr><th>D</th><th>A</th><th>B</th></tr></thead><tbody>${Array.from({length:3},()=>`<tr><td>${"x".repeat(length)}</td><td>9000</td><td>8000</td></tr>`).join("")}</tbody></table></body></html>`;
articles["/teaser"] = '<html><title>Анонс</title><article><h1>Анонс</h1><p>Короткий анонс полезной статьи.</p><a rel="next" href="/full">Читать далее</a></article></html>';
articles["/partial"] = '<html><title>Доступная часть</title><article><h1>Доступная часть</h1><p>Первый раздел статьи о сохранении знаний. Его можно прочитать без подписки.</p><div class="paywall">Для продолжения оформите подписку</div></article></html>';
articles["/loss"] = `<html><title>Потеря структуры</title><article><h1>Потеря структуры</h1><p>${paragraph}</p><video src="/forbidden-resource"></video></article></html>`;
articles["/login"] = '<html><title>Войти</title><main><h1>Войти</h1><form><input name="password" type="password"><button>Войти</button></form></main></html>';
articles["/subscription"] = '<html><title>Подписка</title><main><h1>Оформите подписку</h1><div class="paywall">Для продолжения оформите подписку</div><form><button>Оплатить</button></form></main></html>';
articles["/challenge"] = '<html><title>Проверка</title><main><div id="challenge">Подтвердите, что вы человек</div></main></html>';
articles["/home"] = '<html><title>Главная</title><main><h1>Главная</h1><p>Добро пожаловать на наш сайт.</p><a href="/about">О нас</a></main></html>';
articles["/publications"] = '<html><title>Публикации</title><main><h1>Публикации</h1><article><h2><a href="/one">Первая</a></h2><p>Описание первой публикации.</p></article><article><h2><a href="/two">Вторая</a></h2><p>Описание второй публикации.</p></article></main></html>';
articles["/base"] = '<html><head><title>Ссылки</title><base href="https://source.test/final/"></head><article><p>Короткая полноценная статья со ссылкой.</p><a href="relative">Подробнее</a><a href="javascript:alert(1)">Опасная</a></article></html>';
articles["/unsafe-base"] = articles["/base"].replace('https://source.test/final/', 'javascript:alert(1)');

export const attacks = `<p style="color:red" onclick="alert(1)">Безопасный текст</p><script>alert(1)</script><style>body{display:none}</style><form action="https://evil.invalid"><input name="password"></form><iframe src="https://evil.invalid"></iframe><svg><a xlink:href="javascript:alert(1)">bad</a></svg><math><mtext><img src=x onerror=alert(1)></mtext></math><img src="https://evil.invalid/a"><a href="javascript:alert(1)">bad</a><a href="data:text/html,test">data</a><a href="https://example.com/">safe</a><pre><code>x = 1</code></pre>`;
