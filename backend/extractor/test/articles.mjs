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

// Each source selection mode has a distinct fixture and a combined article.
const imageVariants = {
  normal: '<img src="/images/ok.png" alt="Описание">',
  lazy: '<img src="/images/placeholder.png" data-src="/images/ok.png" alt="Описание">',
  srcset: '<img src="/images/placeholder.png" srcset="/images/small.png 320w, /images/ok.png 1280w" alt="Описание">',
  picture: '<picture><source type="image/svg+xml" srcset="/images/unsafe.svg"><source type="image/png" srcset="/images/small.png 1x, /images/ok.png 2x"><img src="/images/placeholder.png" alt="Описание"></picture>',
  combined: '<picture><source type="image/png" data-srcset="ok.png 2x, small.png 1x"><img src="data:image/gif;base64,AAAA" data-src="placeholder.png" alt="Описание"></picture>',
  missing: '<img src="/images/missing.png" alt="Описание">',
};
for (const [kind, markup] of Object.entries(imageVariants)) articles['/images-'+kind] = `<html><head><title>Иллюстрации</title>${kind==='combined'?'<base href="http://source.test/images/">':''}</head><body><article><h1>Иллюстрации</h1><p>${paragraph}</p><figure>${markup}<figcaption>Подпись иллюстрации</figcaption></figure><p>${paragraph}</p></article></body></html>`;
articles['/images-retry'] = articles['/images-normal'].replace(imageVariants.normal, imageVariants.normal + imageVariants.missing);
articles['/images-all'] = articles['/images-normal'].replace(imageVariants.normal, Object.values(imageVariants).slice(0,4).join(''));
articles['/images-unsafe'] = articles['/images-normal'].replace('/images/ok.png','http://127.0.0.1/blocked');
articles['/images-unsafe-base'] = articles['/images-normal'].replace('<title>', '<base href="javascript:alert(1)"><title>');
articles['/images-userinfo'] = articles['/images-normal'].replace('/images/ok.png','http://user:pass@source.test/images/ok.png');
articles['/images-private-base'] = articles['/images-normal'].replace('<title>', '<base href="http://127.0.0.1/"><title>').replace('/images/ok.png','blocked');

articles['/path/article'] = articles['/images-normal'].replace('/images/ok.png','../images/ok.png');
articles['/images-mixed'] = articles['/images-normal'].replace('/images/ok.png','http://mixed.test/blocked');
articles['/images-scheme'] = articles['/images-normal'].replace('/images/ok.png','file:///etc/passwd');
articles['/images-redirect'] = articles['/images-normal'].replace('/images/ok.png','/images/redirect?to=http://127.0.0.1/blocked');

// Exercise Readability selection instead of the semantic article/main recovery path.
for (const kind of ['normal','lazy','srcset','picture','combined','missing']) {
  articles['/images-div-'+kind] = articles['/images-'+kind].replace('<article>','<div class="article-content">').replace('</article>','</div>');
}
articles['/images-div-loss'] = articles['/images-div-normal'].replace('</body>', '<div class="sidebar"><img src="/images/removed.png" alt="Второстепенная"></div></body>');

articles["/signin"] = '<main><h1>Sign in</h1><p>Enter your account details</p><form><input type="email"><button>Continue</button></form></main>';
articles["/direct-challenge"] = '<main>Подтвердите, что вы человек<p>Пожалуйста, подождите…</p></main>';
articles["/break-challenge"] = '<main><p>Подтвердите, <br>что вы человек</p><p>Пожалуйста, подождите…</p></main>';
articles["/break-fragment"] = '<article><p>Доступный фрагмент. Подтвердите,<br>что вы человек</p><p>Пожалуйста, подождите…</p></article>';
articles["/linked-login"] = '<main><p><a href="/login">Войти</a>, чтобы читать дальше</p><form><input type="password"></form></main>';
articles["/linked-subscribe"] = '<main><p><a href="/subscribe">Subscribe</a> to read more</p></main>';
articles["/linked-login-fragment"] = '<article><p>Доступный фрагмент.</p><p><a href="/login">Войти</a>, чтобы читать дальше</p></article>';
articles["/linked-subscribe-fragment"] = '<article><p>Доступный фрагмент. <a href="/subscribe">Subscribe</a> to read more</p></article>';
articles["/newsletter-auth-topic"] = '<main><h1>Авторизация</h1><p>Короткая заметка.</p><form><label>Newsletter<input type="email"></label><button>Subscribe</button></form></main>';
articles["/mixed-challenge"] = '<main><p>Доступный фрагмент.</p>Подтвердите, <strong>что вы</strong> человек<p>Пожалуйста, подождите…</p></main>';
articles["/mixed-subscription"] = '<article><p>Доступный фрагмент.</p>Оформите <em>подписку</em> на месяц<p>Уже есть подписка?</p></article>';
articles["/monthly-subscription"] = '<main><p>Чтобы читать дальше, оформите подписку на месяц.</p></main>';
articles["/monthly-fragment"] = '<article><p>Доступный фрагмент.</p><p>Чтобы читать дальше, оформите подписку на месяц.</p></article>';
articles["/yearly-fragment"] = '<article><p>Доступный фрагмент. Оформите платную подписку на 2 года.</p></article>';
articles["/search-auth-topic"] = '<main><h1>Авторизация</h1><form role="search"><input type="search"><button>Найти</button></form><p>Права доступа зависят от роли пользователя.</p></main>';
articles["/search-subscription-topic"] = '<main><h1>Подписка</h1><p>Журналы доставляют по почте.</p><form><input name="q"><button>Поиск</button></form></main>';
articles["/password-help"] = '<main><p>Введите адрес электронной почты и пароль для входа в личный кабинет.</p><form><input type="password"><button>Войти</button></form></main>';
articles["/password-fragment"] = '<main><p>Доступный фрагмент.</p><p>Enter your email and password to sign in.</p><form><input type="password"></form></main>';
articles["/subscription-question"] = '<article><p>Почему для чтения требуется подписка?</p></article>';
articles["/subscription-question-short"] = '<article><p>Нужна подписка?</p></article>';
articles["/subscription-followup"] = '<main><h2>Subscribe to read</h2><p>Already a subscriber?</p></main>';
articles["/subscription-followup-ru"] = '<article><p>Оформите подписку</p><p>Уже есть подписка?</p></article>';
articles["/event-subscription"] = '<article><p>Для получения уведомлений требуется подписка на события.</p></article>';
articles["/event-subscription-short"] = '<article><p>Нужна подписка на события браузера.</p></article>';
articles["/challenge-help"] = '<main><p>Для продолжения пройдите проверку безопасности на этой странице.</p><div id="challenge">Подтвердите, что вы человек</div></main>';
articles["/challenge-help-fragment"] = '<main><p>Доступный фрагмент.</p><p>Для продолжения пройдите проверку безопасности на этой странице.</p><div id="challenge">Подтвердите, что вы человек</div></main>';
articles["/text-challenge"] = '<article><p>Доступный фрагмент. Подтвердите, что вы человек.</p></article>';
articles["/text-verify"] = '<article><p><strong>Доступный фрагмент.</strong> Verify that you are human.</p></article>';
articles["/paid-subscription"] = '<article><p>Доступный фрагмент.</p><p>Чтобы читать дальше, оформите платную подписку.</p></article>';
articles["/paid-subscription-only"] = '<main><p>Чтобы читать дальше, оформите платную подписку.</p></main>';
articles["/paid-subscription-question"] = '<article><p>Почему нужна платная подписка? Чтобы читать дальше, оформите платную подписку.</p></article>';
articles["/subscribe"] = '<main><h2>Subscribe to read</h2><p>Choose your plan</p></main>';
articles["/verify"] = '<main><h2>Verify that you are human</h2><p>Please wait</p></main>';
articles["/verify-article"] = '<article><h2>Verify that you are human</h2><p>Please wait</p></article>';
articles["/challenge-widget"] = '<article id="challenge"><h2>Verify that you are human</h2><p>Complete the security check to continue.</p></article>';
articles["/nested-challenge"] = '<div id="challenge"><article><h2>Verify that you are human</h2><p>Complete the security check to continue.</p></article></div>';
articles["/nested-subscription"] = '<div class="paywall"><article><h2>Subscribe to read</h2><p>Choose your plan</p></article></div>';
articles["/header-subscription"] = '<div class="paywall"><article><header><h2>Subscribe to read</h2></header><p>Choose your plan</p></article></div>';
articles["/header-verification"] = '<main><header><div><h2>Verify that you are human</h2></div></header><p>Follow the instructions on your screen.</p></main>';
articles["/header-fragment"] = '<article><p>Доступный фрагмент.</p><header><h2>Subscribe to read</h2></header><p>Choose your plan</p><section><h2>Примечание</h2><p>Ещё один раздел.</p></section></article>';
articles["/no-subscription"] = '<article><h1>Заметка</h1><p>Для чтения не требуется подписка.</p></article>';
articles["/no-subscription-needed"] = '<article><p>Чтобы читать дальше, не нужна подписка.</p></article>';
articles["/subscription-required"] = '<article><p>Для чтения требуется подписка.</p></article>';
articles["/main-aside-wall"] = '<main><h1>Заметка</h1><p>Доступный фрагмент.</p><aside class="paywall">Для продолжения оформите подписку</aside></main>';
articles["/main-aside-prompt"] = '<main><p>Доступный фрагмент.</p><aside>Subscribe to read more</aside></main>';
articles["/main-unrelated-aside"] = '<main><article><p>Короткая заметка.</p></article><aside class="paywall">Subscribe to read more</aside></main>';
articles["/challenge-story"] = '<article class="challenge"><h1>Заметка</h1><p>Короткая заметка о соревновании.</p></article>';
articles["/aside-wall"] = '<article><h1>Заметка</h1><p>Доступный фрагмент.</p><aside class="paywall">Для продолжения оформите подписку</aside></article>';
articles["/aside-prompt"] = '<article><p>Доступный фрагмент.</p><aside>Subscribe to read more</aside></article>';
articles["/unrelated-aside"] = '<article><p>Короткая заметка.</p></article><aside class="paywall">Subscribe to read more</aside>';
articles["/challenge-section"] = '<div id="challenge"><article><h1>Заметка</h1><p>Доступный фрагмент.</p><h2>Verify that you are human</h2><p>Complete the security check to continue.</p></article></div>';
articles["/subscription-widget"] = '<article class="paywall"><h2>Subscribe to read</h2><p>Choose your plan</p></article>';
articles["/newsletter"] = '<article><h1>Заметка</h1><p>Короткая заметка.</p><form><label>Newsletter<input type="email"></label><button>Subscribe</button></form></article>';
articles["/subscribe-form"] = '<main><form><input type="email"><button>Subscribe</button></form></main>';
articles["/text-login"] = '<article><h1>Заметка</h1><p>Доступный фрагмент. Войдите, чтобы читать дальше</p></article>';
articles["/text-subscribe"] = '<article><h1>Заметка</h1><p><strong>Доступный фрагмент.</strong> Subscribe to read more</p></article>';
articles["/auth-topic"] = '<article><h1>Авторизация</h1><p>Права доступа зависят от роли пользователя.</p></article>';
articles["/subscription-topic"] = '<title>Подписка</title><main><p>Журналы доставляют по почте.</p></main>';
articles["/inline-login"] = '<article><h1>Заметка</h1><p>Доступный фрагмент. <span>Войдите, чтобы читать дальше</span></p></article>';
articles["/inline-subscribe"] = '<article><h1>Заметка</h1><p>Доступный фрагмент. <a href="/subscribe"><strong>Subscribe to read more</strong></a></p></article>';
articles["/verify-wait"] = '<article><h2>Verify that you are human</h2><p>Please wait while we verify your browser.</p></article>';
articles["/verify-label"] = '<form><label><input type="checkbox">Я не робот</label></form>';
articles["/robot-story"] = '<article><h1>Заметка</h1><p>Я не робот, мне тоже нужен отдых.</p></article>';
articles["/robot-word"] = '<article><p>Я не робототехник.</p></article>';
articles["/wrapped-challenge"] = '<main class="challenge"><article><h1>Заметка</h1><p>Доступный фрагмент.</p></article><form>Verify that you are human</form></main>';
articles["/wrapped-wall"] = '<div class="paywall"><article><p>Доступный фрагмент.</p></article><form>Войти</form></div>';
articles["/header-login"] = '<header><form><button>Войти</button></form></header><article><p>Короткая заметка.</p></article>';
articles["/body-wall"] = '<body class="paywall"><article><h1>Заметка</h1><p>Доступный фрагмент.</p></article><form><button>Войти</button></form></body>';
articles["/body-challenge"] = '<body id="challenge"><article><p>Доступный фрагмент.</p><p>Пожалуйста, подождите…</p></article></body>';
articles["/robot"] = '<article><p>Подтвердите, что вы не робот</p><form><button>Продолжить</button></form></article>';
articles["/fragment"] = '<article><h1>Заметка</h1><p>Доступный фрагмент.</p><h2>Verify you are human</h2><form>PRIVATE</form></article>';
articles["/ordinary"] = '<title>Заметка</title><script>const text = "Verify you are human"</script><article><p>Вход в музей свободный.</p></article>';

articles["/robot-only"] = '<main><p>Я не робот</p></main>';
articles["/robot-widget"] = '<main><div id="challenge"></div><p>Я не робот</p></main>';
articles["/robot-fragment"] = '<main><p>Доступный фрагмент.</p><div id="challenge"></div><p>Я не робот</p></main>';
articles["/password-reset"] = '<main><form><input type="password"><button>Войти</button></form><p><a href="/reset">Забыли пароль?</a></p></main>';
articles["/password-reset-fragment"] = articles["/password-reset"].replace("<main>", "<main><p>Доступный фрагмент.</p>");
articles["/subscription-necessary"] = '<main><p>Для продолжения чтения необходима подписка.</p></main>';
articles["/subscription-necessary-fragment"] = articles["/subscription-necessary"].replace("<main>", "<main><p>Доступный фрагмент.</p>");
articles["/subscription-unnecessary"] = '<main><p>Для продолжения чтения не необходима подписка.</p></main>';
articles["/subscription-necessary-question"] = '<main><p>Для продолжения чтения необходима подписка?</p></main>';

// JS corpus uses the same article bodies and image transport as phase 2.
export const javascriptArticles = {};
for (const kind of ['normal', 'retry', 'lazy', 'srcset', 'picture', 'combined']) {
  javascriptArticles['js-images-'+kind] = articles['/images-'+kind];
}
// Distinct trailing PNG bytes make choosing a placeholder or small candidate observable.
for (const kind of ['lazy', 'srcset', 'picture', 'combined']) {
  javascriptArticles['js-images-'+kind] = javascriptArticles['js-images-'+kind].replace(/(placeholder|small|ok)\.png/g, (_, name) => name+'.png?variant='+({placeholder:1,small:2,ok:3}[name]));
}
const illustrated = articles['/images-normal'].replace('</article>', '<h2>Раздел JS</h2><pre><code>const dynamic = 31;</code></pre><table><caption>Данные JS</caption><tr><th>Ключ</th><td>Значение JS</td></tr></table></article>');
javascriptArticles['js-images-formatted'] = illustrated.replace('/images/ok.png', 'illustration.png?variant=3').replace('<h2>', '<script>PRIVATE_ACTIVE</script><h2 onclick="alert(1)" style="color:red">');
javascriptArticles['js-images-loss'] = illustrated.replace('</article>', '<video src="/forbidden-resource"></video></article>');
javascriptArticles['js-images-large'] = illustrated.replace('/images/ok.png', '/images/gzip.png?size=5242881');
javascriptArticles['js-images-count'] = illustrated.replace('<img src="/images/ok.png" alt="Описание">', '<img src="/images/ok.png" alt="Описание">'.repeat(101));
javascriptArticles['js-images-total'] = illustrated.replace('<img src="/images/ok.png" alt="Описание">', '<img src="/images/ok.png?size=5242880" alt="Описание">'.repeat(5));
for (const kind of Object.keys(javascriptArticles)) articles['/'+kind] = '<title>Загрузка</title><main id="root" aria-busy="true"></main><script src="/illustrations.js?kind='+kind+'"></script>';
