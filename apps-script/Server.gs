/* =====================================================================
   FOODLINE · Лінії — сервер Google Apps Script (Server.gs)
   API для планшетів і керівника (doGet / doPost), зберігання в Google-таблиці
   (SheetStore), блокування записів, листи, щоденний звіт, тригери, меню.
   Уся бізнес-логіка — у Core.gs (вміст assets/core.js, глобальний LinesCore).

   ЯК РОЗГОРНУТИ
   1. Створіть нову Google-таблицю (напр. «Облік ліній»).
   2. Розширення → Apps Script. У проєкті мають бути два файли:
        Core.gs   — вставте ПОВНИЙ вміст assets/core.js;
        Server.gs — вставте цей файл.
      Новий проєкт уже містить файл «Code.gs» (з function myFunction) — перейменуйте його на Core.gs
      (⋮ біля назви → Перейменувати) і замініть весь його вміст, або видаліть і створіть Core.gs заново.
   3. Налаштування проєкту (⚙) → увімкніть «Показувати файл маніфесту appsscript.json у редакторі»,
      відкрийте appsscript.json і замініть його вміст на apps-script/appsscript.json.
      (Якщо редактор не приймає пояс «Europe/Kyiv», вкажіть «Europe/Kiev».)
   4. Відкрийте файл Server.gs (список функцій над кодом показує функції лише відкритого файлу:
      у Core.gs і appsscript.json функції setup немає), оберіть функцію setup → «Виконати» (або оновіть
      таблицю й скористайтеся меню «Облік ліній → Початкове налаштування») і надайте дозволи:
        «Перевірити дозволи» (з меню таблиці — «Потрібна авторизація» → «Продовжити») → оберіть свій
        обліковий запис. Google покаже попередження
        «Google не перевірив цей застосунок» (Google hasn't verified this app) — це нормально для
        власного скрипту: натисніть «Додатково» (Advanced) → «Перейти до <назва проєкту> (небезпечно)»
        → «Дозволити». Буде створено аркуші, налаштування, токен доступу, аварійний PIN керівника, секрет
        підпису (AUTH_SECRET) й тригери (щоденний звіт; щогодини — строки ТО та оновлення персоналу з довідника).
        Підсумок: із меню — у вікні таблиці; з редактора — у «Журналі виконання» внизу редактора (вікна там немає).
   5. Розгорнути → Нове розгортання → тип «Веб-застосунок»:
        Виконувати від імені: «Я» (Me)   ·   Хто має доступ: «Будь-хто» (Anyone).
      Скопіюйте URL веб-застосунку — він закінчується на /exec — і вставте його в меню
      «Облік ліній → Вказати адресу веб-застосунку (/exec)».
      (Адреса з …/dev — тестова: працює лише для редакторів проєкту, на планшетах — ні.)
   6. Аркуш «Налаштування» → параметр «manager_emails»: адреси керівників через кому (або
      «Керівництво → Налаштування» в застосунку) — та/або «Email» працівників на аркуші «Персонал»:
      керівникам надходять усі листи, механікам і електрикам — про ТО й ремонти, контролю якості —
      про зауваження в чек-листах (якщо задано «Лінії» — лише про ці лінії). Якщо підключено довідник
      персоналу — листи йдуть на email із довідника тим, чия роль або посада є в «roles_notify». Без жодної
      адреси листи-нагадування НЕ надсилаються. Перевірка — меню «Облік ліній → Надіслати звіт зараз».
   7. Меню «Облік ліній → Показати токен і PIN» — введіть адресу (/exec) і токен на планшетах
      (застосунок → «Google-таблиця підприємства» → «Далі» → «Адреса веб-застосунку (/exec)» і «Токен доступу»
      → «Перевірити зв’язок»). Керівники входять у «Керівництво» особисто — обирають себе й вводять власний
      PIN; «PIN керівника» з цього вікна (4–8 цифр) — аварійний ключ власника таблиці.
   8. (Необовʼязково) «Облік ліній → Заповнити демо-даними» — лише в порожню таблицю.
   9. (Необовʼязково) ПЕРСОНАЛ ІЗ ДОВІДНИКА ПІДПРИЄМСТВА. Якщо людей, посади, ролі та PIN веде окрема
      Google-таблиця («довідник»: аркуші «_REF_Employees» і «_REF_Positions»), підключіть її:
        а) обліковий запис, від імені якого працює скрипт (хто розгортав веб-застосунок і виконував
           «Початкове налаштування»), повинен мати право ПЕРЕГЛЯДУ довідника — відкрийте довідник цим
           записом або попросіть власника довідника надати доступ «Читач»;
        б) меню «Облік ліній → Підключити довідник персоналу» → вставте посилання на довідник (або його ID).
           Сервер прочитає довідник, перевірить стовпці й покаже підсумок: скільки людей, скільки з PIN,
           хто може працювати на лініях і хто — відкривати «Керівництво». Те саме можна зробити в застосунку:
           «Керівництво → Налаштування → Довідник персоналу». Назви аркушів довідника, якщо вони інші, —
           параметри «staff_ref_employees» і «staff_ref_positions»; хто що може — «roles_use», «roles_admin»,
           «roles_notify» (ролі з довідника або ID посад).
      Далі персонал оновлюється сам щогодини (і з меню «Оновити персонал з довідника»). Аркуш «Персонал»
      тоді заповнює довідник — тут редагують лише «Лінії». З довідника беруться тільки ID, ПІБ, посада,
      підрозділ, статус, email і ролі; PIN зберігається лише як ключований хеш (стовпець «PIN (хеш)») і
      перевіряється на сервері — на планшети й у журнали не потрапляє ні PIN, ні хеш. Решту стовпців
      довідника (телефони, дати, паролі …) застосунок не копіює. Щоб повернутися до ручного ведення —
      очистьте параметр «staff_source».
   ОНОВЛЕННЯ КОДУ: замініть Core.gs / Server.gs (і appsscript.json, якщо змінився) → знову
   «Облік ліній → Початкове налаштування» (дані не зачіпає; підтвердить нові дозволи) → Розгорнути →
   Керування розгортаннями → ✎ Редагувати → Версія: «Нова версія» → Розгорнути. URL лишається тим самим.
   ОНОВЛЕННЯ З ВЕРСІЇ 1.1 ДО 1.2: вставте заново ОБИДВА файли — Core.gs (повний вміст assets/core.js) і
   Server.gs (appsscript.json не змінився, нових дозволів немає) → «Початкове налаштування» → нова версія
   розгортання, як вище. «Початкове налаштування» допише нові стовпці й параметри, нічого не видаляючи:
   на аркуші «Персонал» колишній стовпець «Посада» (там стояла роль: Оператор, Керівник …) лишається як
   є, а роль кожної людини копіюється в новий стовпець «Роль в обліку»; люди, їхні PIN і «Лінії»
   зберігаються; у журналах зʼявляються стовпці «Підтвердження особи», «Хто анулював» тощо. Планшети
   після оновлення попросять працівників увійти ще раз. Після цього за потреби підключіть довідник (п. 9).
   ЧАСОВИЙ ПОЯС: змінюйте лише параметр «tz» (Керівництво → Налаштування) — застосунок сам переведе
   пояс таблиці, зберігши час записів. Не змінюйте пояс у «Файл → Налаштування таблиці»: Google
   тлумачить уже записані дати в новому поясі, і час усіх записів зсувається.
   МІСЦЕ: Google-таблиця вміщує до 10 млн клітинок (разом із порожніми). Щоденний звіт попередить
   на 70 %; тоді «Облік ліній → Архівувати старі чек-листи» перенесе давні чек-листи в окрему таблицю.

   ДОЗВОЛИ (oauthScopes в appsscript.json):
     spreadsheets         — ця таблиця (SpreadsheetApp.getActiveSpreadsheet(): аркуші, діапазони,
                            перевірка даних, flush), створення таблиці-архіву (SpreadsheetApp.create,
                            лише з меню «Архівувати старі чек-листи») і ЧИТАННЯ довідника персоналу
                            (SpreadsheetApp.openById — лише в readStaffRef_, лише два його аркуші);
     script.container.ui  — SpreadsheetApp.getUi(): меню, повідомлення й запити (лише з меню);
     script.scriptapp     — ScriptApp: тригери (newTrigger / getProjectTriggers / deleteTrigger),
                            getService().getUrl();
     script.send_mail     — MailApp.sendEmail / getRemainingDailyQuota.
   Без окремих дозволів: LockService, CacheService, PropertiesService, ContentService, Utilities,
   Session.getScriptTimeZone, Logger / console.

   Властивості скрипту (Script Properties): API_TOKEN, ADMIN_PIN (створює setup; лише 4–8 цифр — інший
   на планшеті не ввести, setup і «Показати токен і PIN» про це попередять; це аварійний ключ власника —
   керівники входять власним PIN), API_URL (адреса …/exec — меню «Вказати адресу веб-застосунку»);
   AUTH_SECRET — секрет підпису (64 шістнадцяткові символи): ним підписано токени входу працівників і
   хеші PIN на аркуші «Персонал». Створюється сам за першої потреби, ніде не показується й не потрапляє
   в журнал; вручну його не змінюйте й нікому не передавайте. Щоб замінити (напр. після витоку) —
   видаліть властивість: сервер створить новий секрет, усі входи буде скасовано, а хеші PIN одразу
   перезаписано з довідника. Службові: DAILY_TRIGGER (година й пояс
   тригера звіту), LAST_DAILY (день, за який щоденний звіт уже надіслано або не потрібен; невдале
   надсилання за наявності отримувачів — ліміт чи збій пошти — щогодинна задача повторює до кінця дня).
   Лише оголошення var / function на верхньому рівні (порядок завантаження файлів не важливий).
   ===================================================================== */

var SERVER_VERSION = '1.3.0';
var LOCK_WAIT_MS = 25000;               // скільки чекати блокування перед відповіддю LOCKED
var CHUNK_ROWS = 500;                   // since(): читання журналу знизу вгору порціями
var UPDATE_GAP_ROWS = 50;               // update(): рядки ближче за це — одна група
var UPDATE_MAX_RUNS = 8;                // update(): до стількох відрізків — запис без читання, інакше діапазоном
var FIND_GAP_ROWS = 20;                 // findBy(): знайдені рядки ближче за це — одним читанням діапазону
var ADMIN_FAILS_PER_DEVICE = 10;        // невдалих спроб PIN керівника з одного пристрою …
var ADMIN_FAILS_GLOBAL = 60;            // … і з усіх пристроїв разом …
var ADMIN_WINDOW_SEC = 600;             // … за 10 хвилин
var LOGIN_FAILS_PER_DEVICE = 5;         // невірних PIN працівника: на одну людину з одного пристрою за ті самі 10 хвилин …
var LOGIN_FAILS_GLOBAL = 100;           // … і на всіх разом
var LOCK_WINDOW_SEC = 21600;            // «довге» вікно — 6 годин (найдовший строк зберігання в CacheService)
var LOGIN_FAILS_PER_STAFF = 15;         // РІЗНИХ невірних PIN на одну людину з усіх пристроїв за 6 годин — далі пауза до кінця вікна
var ADMIN_FAILS_LONG = 30;              // РІЗНИХ невірних аварійних PIN з усіх пристроїв за 6 годин — так само
var LOGIN_FAILS_LONG = 80;              // РІЗНИХ невірних PIN на всіх людей разом за 6 годин — пауза перевірки PIN для всіх
var LOCK_MANY = 3;                      // пауза в стількох людей за 6 годин — окремий лист «схоже на підбір»
var REF_CHANGES_MAX = 6;                // підключень / відключень довідника персоналу із застосунку за 6 годин
var DEVICE_MIN_SEC = 5;                 // той самий контролер частіше не обробляється (відповідь skipped)
var LOGIN_LOCK_MS = 5000;               // скільки чекати блокування, щоб записати невдалу спробу без втрат
var AUTH_SECRET_RE = /^[0-9a-f]{64}$/;  // секрет підпису (властивість скрипту AUTH_SECRET)
var AUTH_FRESH_ = false;                // у цьому виконанні створено новий AUTH_SECRET (див. secretSync_)
var LOCK_HELD_ = 0;                     // це виконання вже тримає блокування скрипту (глибина; див. SheetStore.lock)
var REF_ISSUES_SHOWN = 5;               // скільки зауважень довідника показувати у вікні меню
var REF_MOVED_MSG = 'Налаштування довідника персоналу щойно змінилися — повторіть спробу';
var REF_OFF_MSG = 'Довідник персоналу не підключено — вкажіть його адресу в налаштуваннях';
var MENU_TITLE = 'Облік ліній';
var MAIL_NAME = 'Облік ліній';
var JSONP_RE = /^[A-Za-z_$][\w$]{0,63}$/;
var HEAD_BG = '#f3ead7';
var SERVICE_BG = '#d9d9d9';
var SERVICE_FG = '#5f5f5f';
var NOTE_SERVICE = 'Службовий стовпець: його заповнює система. Не змінюйте вручну — значення буде перераховано.';
var NOTE_SECRET = 'PIN працівника (4–8 цифр, необовʼязково). Стовпець має формат «Звичайний текст» — PIN із нулем ' +
  'на початку (0427) зберігається як є; не змінюйте формат. PIN перевіряє сервер — на планшети він не передається. ' +
  'Якщо підключено довідник персоналу, PIN береться з довідника, а цей стовпець не діє.';
var NOTE_KEY_HASH = 'Службовий стовпець: ключований хеш ключа контролера (сам ключ у таблиці не зберігається). Не змінюйте й не копіюйте — ' +
  'новий ключ видає «Керівництво → Налаштування → Контролери» або меню «Облік ліній → Ключ контролера».';
var NOTE_PIN_HASH = 'Службовий стовпець: ключований хеш PIN із довідника персоналу (сам PIN у цій таблиці не зберігається). ' +
  'Заповнюється під час оновлення з довідника. Не змінюйте й не копіюйте вручну.';
var NOTE_STAFF_REF = 'Персонал підключено до довідника підприємства: людей, посади, ролі та PIN веде довідник, аркуш ' +
  'оновлюється автоматично (щогодини та з меню «Облік ліній → Оновити персонал з довідника»). Тут редагують лише ' +
  'стовпець «Лінії» — решту змін буде перезаписано.';
var CELL_LIMIT = 10000000;              // ліміт клітинок Google-таблиці (усі аркуші, і порожні клітинки теж)
var CELL_WARN = 7000000;                // з цього обсягу — попередження в щоденному звіті
var GROW_ROWS = 500;                    // запас рядків, що додається в кінець аркуша
var ARCHIVE_TABLES = ['checks', 'answers'];   // що архівуємо (ядро не перераховує з них мотогодини й лічильники)
var ARCHIVE_MONTHS = 12;                // типово — старші за рік
var ARCHIVE_MIN_MONTHS = 6;
var ARCHIVE_CHUNK = 5000;               // рядків за крок (кожен крок — окреме коротке блокування)
var ARCHIVE_BUDGET_MS = 240000;         // не довше 4 хв за запуск (ліміт виконання Apps Script — 6 хв)
// …/macros/s/<id>/exec; Google Workspace — …/a/macros/<домен>/s/<id>/exec (старий вигляд — …/a/<домен>/macros/s/…)
var EXEC_URL_RE = /^https:\/\/script\.google\.com\/(macros|a\/macros\/[^\/\s]+|a\/[^\/\s]+\/macros)\/s\/[A-Za-z0-9_\-]+\/exec$/;
var NOTE_LOG = 'Журнал заповнює застосунок, нові записи — внизу. Не сортуйте й не видаляйте рядки (для перегляду — фільтр). ' +
  'Помилковий запис анулюйте в застосунку (Керівництво → Журнал).';
var NOTE_PLAN = 'Аркуш формується автоматично (щодня та з меню «Облік ліній»). Ручні зміни буде перезаписано.';

/* =====================================================================
   HTTP: doGet / doPost
   ===================================================================== */

/* GET: ?action=…&token=…&payload=<JSON>[&callback=fn]. Резервний канал клієнта (JSONP), коли POST
   блокується мережею, — тому приймає й записи (пакети ідемпотентні за id операцій) */
function doGet(e) {
  var p = (e && e.parameter) || {};
  var cb = p.callback === undefined || p.callback === null ? '' : String(p.callback);
  if (cb && !JSONP_RE.test(cb)) {
    return jsonOut_({ ok: false, error: 'BAD_REQUEST', message: 'Некоректна назва функції callback' });
  }
  var req = null, res;
  try { req = getRequest_(p); } catch (err) { res = { ok: false, error: 'BAD_REQUEST', message: 'Некоректний JSON у параметрі payload' }; }
  if (!res) res = handleRequest_(req);
  return cb ? jsonpOut_(cb, res) : jsonOut_(res);
}

/* POST: тіло — JSON (Content-Type text/plain, щоб браузер не робив preflight) */
function doPost(e) {
  var req = {};
  try {
    var body = e && e.postData ? e.postData.contents : '';
    if (body) {
      req = JSON.parse(body);
      if (!req || typeof req !== 'object' || Array.isArray(req)) throw new Error('not an object');
    }
  } catch (err) {
    return jsonOut_({ ok: false, error: 'BAD_REQUEST', message: 'Некоректний JSON у тілі запиту' });
  }
  var p = (e && e.parameter) || {};
  for (var k in p) if (has_(p, k) && !has_(req, k) && k !== 'callback' && k !== '__proto__') req[k] = p[k];
  return jsonOut_(handleRequest_(req));
}

function getRequest_(p) {
  var req = {}, k;
  if (p.payload) {
    var o = JSON.parse(String(p.payload));
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('payload is not an object');
    // ключ "__proto__" не копіюємо: присвоєння req['__proto__'] підмінило б прототип запиту (і «успадковані» поля)
    for (k in o) if (has_(o, k) && k !== '__proto__') req[k] = o[k];
  }
  for (k in p) if (has_(p, k) && k !== 'payload' && k !== 'callback' && k !== '__proto__') req[k] = p[k];
  return req;
}

function jsonOut_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function jsonpOut_(cb, o) {
  // U+2028 / U+2029 недопустимі в JS-рядках старих рушіїв
  var s = JSON.stringify(o).split(String.fromCharCode(0x2028)).join('\\u2028').split(String.fromCharCode(0x2029)).join('\\u2029');
  return ContentService.createTextOutput('/**/' + cb + '(' + s + ');').setMimeType(ContentService.MimeType.JAVASCRIPT);
}

/* =====================================================================
   Обробка запиту: токен → права керівника (аварійний PIN власника або особистий вхід) → дія ядра
   (запис — під блокуванням) → листи
   (читання — без блокування; лише якщо воно знайшло рядки таблиці без відліку — persistInit_)
   Окремо: login — обмеження спроб PIN (loginAction_); staff_sync і settings_save з адресою довідника —
   довідник персоналу читає сам сервер (staffSyncAction_, settingsRef_); клієнт передати його не може.
   ===================================================================== */
function handleRequest_(req) {
  try {
    req = req && typeof req === 'object' && !Array.isArray(req) ? req : {};
    stripRef_(req);
    var action = str_(req.action);
    var info = has_(LinesCore.ACTIONS, action) ? LinesCore.ACTIONS[action] : null;
    // запит контролера (ingest): токена планшетів у нього немає — його підтверджує власний ключ контролера
    if (info && info.device) return deviceAction_(req);
    var props = PropertiesService.getScriptProperties();
    var token = props.getProperty('API_TOKEN') || '';
    if (!token || !safeEq_(req.token, token)) {
      // без токена відповідає лише ping (перевірка адреси), і то без даних
      if (action === 'ping' || action === '') return { ok: true, version: LinesCore.VERSION };
      return errOut_('BAD_TOKEN');
    }
    var adm = adminAuth_(req, props);
    // аварійний PIN зараз не перевіряється (пауза після невірних спроб): запит із ним не виконуємо взагалі — інакше
    // «Керівництво» отримало б дані без прав керівника й вирішило б, що PIN більше не діє
    if (adm.busy) return errOut_('LOCKED');
    if (adm.limited) return errOut_('RATE_LIMIT');
    var ctx = { admin: adm.admin, device: str_(req.device).slice(0, 120) };
    var store = new SheetStore(), env = gasEnv_();
    var app = LinesCore.createApp(store, env);
    secretSync_(store, app);
    if (adm.locked) lockAlert_(store, app, { what: 'owner', until: adm.locked });
    if (action === 'login') return loginAction_(req, ctx, store, app, env.secret);
    if (info && info.admin) {
      // Дія керівника: аварійний PIN власника (adminAuth_) або особистий вхід — токен із login (req.op_token), роль
      // керівника і вхід саме з PIN. Ядро перевіряє це й саме, але без прав дію не передаємо йому взагалі: запис
      // керівника має виконуватися лише під блокуванням. «Персонал» заради токена читаємо тільки тут
      var by = 'аварійний PIN власника';
      if (!ctx.admin) {
        var who = app.actor(req);
        if (!who || !who.admin) return errOut_('ADMIN_REQUIRED');
        by = who.name + ' (особистий вхід)';
      }
      if (action === 'staff_sync') return staffSyncAction_(req, ctx, store, app);
      var refOff = null;
      if (action === 'settings_save') {
        var ch = refChange_(req.values, store, env, app);
        if (ch && ch.error) return ch.error;
        if (ch || refClears_(req.values, app)) {
          // підключення й відключення довідника: не частіше REF_CHANGES_MAX (вдалих) за 6 годин і з листом керівникам
          if (!refQuota_(false)) {
            return errOut_('RATE_LIMIT', 'Довідник персоналу вже кілька разів перемикали за останні години — наступну зміну ' +
              'можна зробити пізніше або з меню таблиці «' + MENU_TITLE + '»');
          }
          var alertTo = app.recipients('digest');
          if (ch) return settingsRef_(req, ctx, store, env, app, ch, { by: by, also: alertTo });
          refOff = { mode: 'off', by: by, also: alertTo, device: ctx.device };
        }
      }
    }
    var res;
    if (info && info.write) {
      var held = action === 'batch' ? batchHold_(req) : [];
      res = store.lock(function () {
        var r = app.handle(req, ctx);
        var list = takeNotify_(r);
        if (r && r.ok && refOff) { refQuota_(true); list.push(app.refNotice(refOff)); }
        if (list.length) {
          try { deliver_(store, app, list); } catch (e) { console.error('Сповіщення не надіслано: ' + errText_(e)); }
        }
        if (r && r.ok) afterWrite_(action, req, store, app);
        return r;
      });
      batchUnhold_(res, held);
    } else {
      res = app.handle(req, ctx);
      takeNotify_(res);
      if (action === 'ping' && res && res.ok) res.server = SERVER_VERSION;
      persistInit_(store, app);
    }
    return res;
  } catch (e) {
    if (typeof LinesCore === 'undefined') {
      return { ok: false, error: 'SERVER_ERROR', message: 'Помилка сервера: не знайдено LinesCore — додайте до проєкту файл Core.gs' };
    }
    return LinesCore.util.errorResponse(e);
  }
}

/* Запит контролера в шафі (дії з позначкою device — ingest, див. docs/sensors.md). Токена планшетів контролер не має:
   він нічого не читає й не може писати від імені людей — лише передає лічильники своїх входів під власним ключем.
     • ключ перевіряється ДО блокування (читається лише аркуш «Контролери»): чужий або помилковий запит не стає в
       чергу записів. Лічильника невдалих спроб тут немає навмисно: ключ — 32 випадкові символи, підбором його не
       вгадати, а спільна пауза дала б сторонньому спосіб зупинити прийом даних від справжнього контролера;
     • той самий контролер частіше ніж раз на DEVICE_MIN_SEC не обробляється (skipped) — планшети не чекають через
       контролер, що «зациклився»; лічильники наростаючі, тож пропущене повідомлення нічого не губить.
   Сама обробка — під блокуванням, як будь-який запис (ядро там перевіряє ключ ще раз) */
function deviceAction_(req) {
  var cache = CacheService.getScriptCache();
  var store = new SheetStore(), app = LinesCore.createApp(store, gasEnv_());
  secretSync_(store, app);
  var chk = app.deviceCheck(req);
  if (!chk || !chk.ok) return chk || errOut_('BAD_DEVICE');
  var id = str_(req.dev).slice(0, 80), gate = 'fl_dv_t_' + LinesCore.sha256('dv:' + id).slice(0, 32), recent = null;
  try { recent = cache.get(gate); } catch (e) { recent = null; }
  if (recent) return { ok: true, skipped: true, dev: id, t: Math.floor(Date.now() / 1000) };
  var res = store.lock(function () {
    var r = app.handle(req, { device: 'Контролер ' + id });
    var list = takeNotify_(r);
    if (list.length) {
      try { deliver_(store, app, list); } catch (e) { console.error('Сповіщення не надіслано: ' + errText_(e)); }
    }
    return r;
  });
  if (res && res.ok) { try { cache.put(gate, '1', DEVICE_MIN_SEC); } catch (e2) { /* кеш недоступний — без обмеження частоти */ } }
  return res;
}

/* Довідник персоналу в запит (req._ref) кладе лише сам сервер — після того, як прочитав його з таблиці підприємства.
   Усе, що надіслав клієнт під цим імʼям (і в операціях пакета), викидається одразу після розбору запиту: інакше
   можна було б «підсунути» довідник із власними людьми, ролями керівника та відомим PIN */
function stripRef_(req) {
  dropRef_(req);
  if (Array.isArray(req.ops)) req.ops.forEach(dropRef_);
}
function dropRef_(o) {
  if (!o || typeof o !== 'object') return;
  delete o._ref;
  delete o.__proto__;                        // власне поле "__proto__" з JSON: копії запиту нічого з нього не успадкують
  if (o._ref !== undefined) o._ref = null;   // значення з прототипу (якщо він усе ж підмінений) перекриваємо власним порожнім
}

/* Вхід працівника (login): PIN перевіряє ядро, сервер обмежує підбір лічильниками CacheService:
     • людина + пристрій — LOGIN_FAILS_PER_DEVICE невірних PIN за 10 хвилин (помилки набору);
     • усі разом — LOGIN_FAILS_GLOBAL за 10 хвилин (потік запитів);
     • людина з усіх пристроїв — LOGIN_FAILS_PER_STAFF РІЗНИХ невірних PIN за 6 годин;
     • усі люди разом — LOGIN_FAILS_LONG РІЗНИХ невірних PIN за 6 годин (підбір «потроху в кожного»).
   Поки діє будь-яка з пауз, PIN не перевіряється: відповідь RATE_LIMIT з until (до коли) і locked — true для
   «довгих» пауз. Роботу це не зупиняє: планшет пропонує працювати без підтвердження (записи отримують позначку
   «Не підтверджено»), у «Керівництво» під час паузи не ввійти. Про «довгі» паузи керівникам іде лист (lockAlert_),
   знімає їх меню «Зняти паузи входу» (unlockLogins).
   Рахується лише відповідь BAD_PIN; повтор того самого невірного PIN не рахується (з того самого пристрою — зовсім,
   у «довгих» вікнах — для тієї самої людини); вдалий вхід скидає лише лічильник «людина + пристрій». У кеші — тільки
   ключовані відбитки невдалих спроб, не PIN; PIN не потрапляє й у журнал. Запит без PIN підбором бути не може —
   його не обмежуємо й виконуємо без блокування.
   Запит із PIN виконується лише під блокуванням скрипту (pinLock_): перевірка лічильників, сама перевірка PIN і
   запис невдалої спроби — одна неподільна дія. Інакше пачка одночасних запитів устигала б пройти перевірку
   лічильників до першого запису, а «чуже» довге блокування дозволяло б губити спроби. Блокування зайняте довше
   LOGIN_LOCK_MS — PIN не перевіряється зовсім (LOCKED: «спробуйте ще раз») */
function loginAction_(req, ctx, store, app, secret) {
  var sid = LinesCore.util.toStr(req.staff_id), pin = LinesCore.util.toStr(req.pin);
  if (!sid || !pin || sid.length > 120) return app.handle(req, ctx);       // задовгий код — не людина зі списку (NOT_FOUND)
  var lk = pinLock_(), res, hit = null;
  if (!lk) return errOut_('LOCKED');
  try {
    var cache = CacheService.getScriptCache(), K = loginKeys_(sid, req.device), L = LOCK_WINDOW_SEC, W = ADMIN_WINDOW_SEC;
    var c = failGet_(cache, K.staff, L);
    if (c.n >= LOGIN_FAILS_PER_STAFF) return lockedOut_(app, 'staff', c.t + L * 1000);
    c = failGet_(cache, K.long, L);
    if (c.n >= LOGIN_FAILS_LONG) return lockedOut_(app, 'all', c.t + L * 1000);
    c = failGet_(cache, K.dev);
    if (c.n >= LOGIN_FAILS_PER_DEVICE) return lockedOut_(app, 'device', c.t + W * 1000);
    c = failGet_(cache, K.all);
    if (c.n >= LOGIN_FAILS_GLOBAL) return lockedOut_(app, 'flood', c.t + W * 1000);
    res = app.handle(req, ctx);
    if (res && res.ok) {
      try { cache.remove(K.dev); } catch (e) { /* кеш недоступний */ }
    } else if (res && res.error === 'BAD_PIN') {
      hit = loginFail_(cache, K, LinesCore.hmac(secret, 'login-fail|' + sid + '|' + pin.slice(0, 64)).slice(0, 16));
    }
  } finally {
    lk.releaseLock();
  }
  if (hit) lockAlert_(store, app, { what: 'staff', staff_id: sid, until: hit.until, count: hit.count, all: hit.all });
  return res;
}
/* блокування скрипту на час перевірки PIN → блокування (звільнити: releaseLock) | null — зайняте */
function pinLock_() {
  try { var lk = LockService.getScriptLock(); return lk.tryLock(LOGIN_LOCK_MS) ? lk : null; } catch (e) { return null; }
}
function loginKeys_(sid, device) {
  return { dev: 'fl_lg_' + LinesCore.sha256('lg:' + JSON.stringify([sid, str_(device).slice(0, 120)])).slice(0, 32),
    staff: 'fl_ls_' + LinesCore.sha256('ls:' + sid).slice(0, 32), all: 'fl_lg_all', long: 'fl_lg_long', locks: 'fl_lk_n' };
}
/* відповідь на вхід, коли PIN зараз не перевіряється. why: 'staff' | 'all' — «довга» пауза (locked: true),
   'device' | 'flood' — коротка; until — до коли (мс) */
function lockedOut_(app, why, until) {
  var at = '', end = new Date(until);
  try { at = app.timeKit().fmtHM(end); } catch (e) { at = ''; }
  var till = at ? ' до ' + at : '';
  var text = why === 'staff' ? 'Вхід із PIN для цієї людини призупинено' + till + ' — забагато невірних PIN'
    : why === 'all' ? 'Перевірку PIN призупинено для всіх' + till + ' — забагато невірних PIN'
      : why === 'device' ? 'Забагато невірних PIN — на цьому пристрої PIN цієї людини не перевіряється' + till
        : 'Забагато невдалих спроб входу — PIN не перевіряється' + till;
  var r = errOut_('RATE_LIMIT', text);
  r.locked = why === 'staff' || why === 'all';
  r.until = end.toISOString();
  return r;
}
/* записати невдалу спробу входу працівника (виклик — під pinLock_). → null або {until, count, all}: until — до коли
   пауза цієї людини, якщо почалася саме зараз (count — у скількох людей пауза почалася за останні 6 годин);
   all — до коли пауза для всіх, якщо почалася саме зараз */
function loginFail_(cache, K, mark) {
  var d = failGet_(cache, K.dev);
  if (d.last === mark) return null;          // той самий невірний PIN з цього пристрою вже враховано
  d.last = mark;
  failBump_(cache, K.dev, d);
  failBump_(cache, K.all, failGet_(cache, K.all));
  var out = null, all = longBump_(cache, K.long, mark, LOGIN_FAILS_LONG);
  if (all) out = { all: all };
  var until = longBump_(cache, K.staff, mark, LOGIN_FAILS_PER_STAFF);
  if (until) {
    var c = failGet_(cache, K.locks, LOCK_WINDOW_SEC);
    failBump_(cache, K.locks, c, LOCK_WINDOW_SEC);
    out = out || {};
    out.until = until;
    out.count = c.n;
  }
  return out;
}
/* «Довгий» лічильник РІЗНИХ невірних PIN (вікно LOCK_WINDOW_SEC): уже врахований PIN (його відбиток mark) вдруге не
   рахується — планшет, що повторює той самий невірний PIN, паузи не спричинить.
   → до коли діє пауза (мс), якщо саме ця спроба довела лічильник до cap; інакше 0 */
function longBump_(cache, key, mark, cap) {
  var o = failGet_(cache, key, LOCK_WINDOW_SEC), seen = Array.isArray(o.m) ? o.m : [];
  if (seen.indexOf(mark) >= 0) return 0;
  if (seen.length < cap) seen.push(mark);
  o.m = seen;
  failBump_(cache, key, o, LOCK_WINDOW_SEC);
  return o.n === cap ? o.t + LOCK_WINDOW_SEC * 1000 : 0;
}
/* Лист керівникам про паузу входу (текст і ключ — ядро, lockNotice: не частіше одного листа кожного виду на чверть
   доби). Надсилання й запис у «Сповіщення» — під блокуванням сховища. Будь-який збій — лише в журнал (без імен):
   відповідь на сам запит від листа не залежить.
   o: {what: 'staff' | 'owner', staff_id, until (мс) — пауза людини / власника, count — у скількох людей пауза за
   останні 6 годин, all (мс) — пауза для всіх} */
function lockAlert_(store, app, o) {
  try {
    var owner = o.what === 'owner', hours = Math.round(LOCK_WINDOW_SEC / 3600), list = [];
    var note = function (what, fails, extra) { list.push(app.lockNotice(copyTo_({ what: what, fails: fails, hours: hours, menu: MENU_TITLE }, extra))); };
    if (owner) note('owner', ADMIN_FAILS_LONG, { until: new Date(o.until) });
    else {
      if (o.until) note('staff', LOGIN_FAILS_PER_STAFF, { staff_id: o.staff_id, until: new Date(o.until) });
      if (o.until && o.count >= LOCK_MANY) note('many', LOGIN_FAILS_PER_STAFF, { count: o.count });
      if (o.all) note('all', LOGIN_FAILS_LONG, { until: new Date(o.all) });
    }
    if (!list.length) return;
    console.warn('Пауза входу після невірних PIN: ' + (owner ? 'аварійний PIN власника' : (o.all ? 'для всіх' : 'PIN працівника') +
      (o.count > 1 ? ' (уже ' + o.count + ' людей за ' + hours + ' год)' : '')));
    store.lock(function () { deliver_(store, app, list); });
  } catch (e) {
    console.warn('Лист про паузу входу не надіслано: ' + errText_(e));
  }
}
function copyTo_(a, b) { var r = copy_(a); for (var k in b) if (has_(b, k)) r[k] = b[k]; return r; }

/* Дія staff_sync («Оновити зараз» у «Керівництві»): довідник читає сервер — поза блокуванням (чужа таблиця, повільно),
   а запис у «Персонал» робить ядро під блокуванням, отримавши прочитане в req._ref */
function staffSyncAction_(req, ctx, store, app) {
  var S = app.settings();
  if (!S.staff_source) return errOut_('BAD_REQUEST', REF_OFF_MSG);
  var ref;
  try { ref = readRefNoted_(store, app, S); } catch (e) { return LinesCore.util.errorResponse(e); }
  return store.lock(function () {
    if (!refSame_(ref, refAddr_(app.settings()))) return errOut_('BAD_REQUEST', REF_MOVED_MSG);
    req._ref = ref;
    var r;
    try { r = app.handle(req, ctx); } finally { delete req._ref; }
    if (r && r.ok) staffNoteSafe_(store, app);
    return r;
  });
}

/* адреса довідника в налаштуваннях S: {id — ID таблиці ('' — не задано), sheets — назви двох аркушів} */
function refAddr_(S) {
  return { id: LinesCore.util.sheetId(S.staff_source), sheets: [str_(S.staff_ref_employees), str_(S.staff_ref_positions)] };
}
function refSame_(a, b) { return a.id === b.id && a.sheets[0] === b.sheets[0] && a.sheets[1] === b.sheets[1]; }

/* застосунок ядра над копією налаштувань (і персоналу) в памʼяті — «сухий» прогін дій без запису в таблицю */
function dryApp_(store, env, withStaff) {
  var data = { settings: store.all('settings') };
  if (withStaff) data.staff = store.all('staff');
  return LinesCore.createApp(new LinesCore.MemoryStore(data), env);
}

/* Чи змінює settings_save підключення довідника: нова непорожня адреса або інші назви його аркушів, коли адресу
   задано. → null (звичайне збереження: і очищення адреси — назад до ручного ведення) | {error: відповідь ядра —
   значення не пройшли перевірку} | {S: налаштування, якими вони стануть}. Нові значення тлумачить саме ядро
   («сухий» прогін), а не сервер */
function refChange_(values, store, env, app) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return null;
  if (!has_(values, 'staff_source') && !has_(values, 'staff_ref_employees') && !has_(values, 'staff_ref_positions')) return null;
  var dry = dryApp_(store, env, false);
  var r = dry.handle({ action: 'settings_save', values: values }, { admin: true });
  if (!r || !r.ok) return { error: r };
  var S = dry.settings(), next = refAddr_(S);
  if (!next.id || refSame_(next, refAddr_(app.settings()))) return null;
  return { S: S };
}
/* settings_save, що підключає довідник: спершу читаємо його за НОВОЮ адресою й назвами аркушів (поза блокуванням).
   Не прочитали — BAD_REQUEST, і нічого не збережено; прочитали — зберігаємо разом із людьми (saveWithRef_) */
function settingsRef_(req, ctx, store, env, app, ch, note) {
  var ref;
  try { ref = readStaffRef_(ch.S); } catch (e) { return LinesCore.util.errorResponse(e); }
  return store.lock(function () {
    var r = saveWithRef_(store, env, app, req.values, ref, ctx, req.op_token);
    if (r && r.ok) {
      afterWrite_('settings_save', req, store, app);
      refQuota_(true);
      refAlert_(store, app, { mode: 'on', by: note && note.by, also: note && note.also, device: ctx.device, sum: r.staff_sync });
    }
    return r;
  });
}
/* settings_save очищає адресу підключеного довідника (назад до ручного ведення персоналу) */
function refClears_(values, app) {
  return !!values && typeof values === 'object' && !Array.isArray(values) && has_(values, 'staff_source') &&
    str_(values.staff_source) === '' && !!app.settings().staff_source;
}
/* не більше REF_CHANGES_MAX вдалих підключень / відключень довідника із застосунку за 6 годин: кожне перемикання
   одразу міняє людей і PIN на всіх планшетах і шле лист керівникам. Невдалі спроби (немає доступу, не той аркуш)
   не рахуються; меню таблиці цим не обмежене. use — зарахувати ще одну зміну. → true — можна */
function refQuota_(use) {
  var cache = CacheService.getScriptCache(), c = failGet_(cache, 'fl_ref_n', LOCK_WINDOW_SEC);
  if (c.n >= REF_CHANGES_MAX) return false;
  if (use) failBump_(cache, 'fl_ref_n', c, LOCK_WINDOW_SEC);
  return true;
}
/* лист керівникам про підключення / відключення довідника (виклик — під блокуванням сховища); збій — у журнал */
function refAlert_(store, app, o) {
  try { deliver_(store, app, [app.refNotice(o)]); } catch (e) { console.warn('Лист про зміну довідника персоналу не надіслано: ' + errText_(e)); }
}
/* Під блокуванням: зберегти налаштування values разом із людьми з щойно прочитаного довідника ref. Спершу все
   перевіряється в памʼяті на свіжих даних: значення чи довідник не годяться (немає стовпця, жодного активного …) —
   у таблицю не потрапляє нічого. Потім насправді: решта параметрів (списки ролей, назви аркушів) → люди з довідника
   → адреса довідника; режим перемикається останнім, коли люди вже є в «Персонал».
   → відповідь settings_save, до якої додано staff_sync — підсумок синхронізації */
function saveWithRef_(store, env, app, values, ref, ctx, opToken) {
  var dry = dryApp_(store, env, true);
  var d = dry.handle({ action: 'settings_save', values: values }, { admin: true });
  if (!d || !d.ok) return d;
  if (!refSame_(ref, refAddr_(dry.settings()))) return errOut_('BAD_REQUEST', REF_MOVED_MSG);
  try { dry.importStaff(ref); } catch (e) { return LinesCore.util.errorResponse(e); }
  var first = {}, last = {}, k;
  for (k in values) {
    if (!has_(values, k)) continue;
    if (k === 'staff_source') last[k] = values[k]; else first[k] = values[k];
  }
  var r = app.handle({ action: 'settings_save', values: first, op_token: opToken }, ctx);    // і права керівника — ще раз, уже під блокуванням
  if (!r || !r.ok) return r;
  var sum = app.importStaff(ref);
  // права щойно перевірено під цим самим блокуванням: після importStaff сам керівник міг зникнути зі списку (його
  // немає в новому довіднику) — зупинка тут лишила б нових людей зі старою адресою довідника
  r = app.handle({ action: 'settings_save', values: last }, { admin: true, device: ctx && ctx.device });
  if (r && r.ok) r.staff_sync = LinesCore.wire(sum);
  return r;
}

/* settings_save у пакеті не може підключати довідник персоналу чи міняти назви його аркушів: довідник читає сервер,
   і лише окремим запитом (інакше режим довідника ввімкнувся б без перевірки й без людей). Такі операції до ядра
   не доходять — на їхньому місці у відповіді пакета помилка; решта операцій виконується. Відключення довідника
   (очищення адреси) — так само лише окремим запитом: воно теж обмежене за кількістю й сповіщає керівників */
function batchHold_(req) {
  var held = [], keep = [];
  if (!Array.isArray(req.ops) || req.ops.length > 50) return held;      // завеликий пакет ядро відхилить цілком
  req.ops.forEach(function (op, i) {
    var v = op && typeof op === 'object' && str_(op.action) === 'settings_save' ? op.values : null;
    if (v && typeof v === 'object' && (has_(v, 'staff_source') || has_(v, 'staff_ref_employees') || has_(v, 'staff_ref_positions'))) {
      held.push({ at: i, op_id: op.op_id !== undefined ? op.op_id : null });
    } else keep.push(op);
  });
  if (held.length) req.ops = keep;
  return held;
}
function batchUnhold_(res, held) {
  if (!held.length || !res || !res.ok || !Array.isArray(res.results)) return;
  held.forEach(function (x) {
    res.results.splice(x.at, 0, { op_id: x.op_id, ok: false, error: 'BAD_REQUEST',
      message: 'Довідник персоналу підключають і відключають окремим запитом, не в пакеті' });
  });
}

/* READ-дія знайшла рядки регламенту / агрегатів, додані прямо в таблиці без відліку («Відлік від дати» /
   «Створено»): ядро обчислило відлік лише в пам'яті. Записуємо його одразу під коротким блокуванням —
   інакше до найближчого запису чи щогодинної задачі кожне оновлення планшета брало б відлік «зараз»
   (0 % інтервалу). Зайнято — не чекаємо: наступний запит спробує ще раз */
function persistInit_(store, app) {
  if (!app.pendingInit || !app.pendingInit()) return;
  try { store.lock(function () { app.initSheetRows(); }, 3000); } catch (e) { console.warn('Відлік рядків таблиці не записано: ' + errText_(e)); }
}

function errOut_(code, message) {
  return { ok: false, error: code, message: message || LinesCore.ERR_MSG[code] || code };
}

/* Аварійний PIN власника: обмеження невдалих спроб через CacheService — ADMIN_FAILS_PER_DEVICE з одного пристрою й
   ADMIN_FAILS_GLOBAL з усіх за 10 хвилин; ADMIN_FAILS_LONG РІЗНИХ невірних PIN за 6 годин — пауза до кінця вікна
   (лист керівникам — lockAlert_, зняти — unlockLogins). Повтор того самого невірного PIN (напр. вкладка зі старим
   PIN) рахується один раз.
   PIN порівнюється лише під блокуванням скрипту (pinLock_): перевірка лічильників, порівняння й запис невдалої
   спроби — одна неподільна дія, тож одночасні запити не перевіряють здогади «пачкою» повз лічильник. Блокування
   зайняте довше LOGIN_LOCK_MS — PIN не перевіряється зовсім (busy → LOCKED: «спробуйте ще раз»). Особистий вхід
   керівника (токен) блокування не потребує — так і працює «Керівництво» щодня.
   → {admin, limited — PIN зараз не перевіряється, busy, failed, locked — до коли пауза (мс), якщо почалася зараз} */
function adminAuth_(req, props) {
  var given = str_(req.admin);
  if (!given) return { admin: false, limited: false };
  var lk = pinLock_();
  if (!lk) return { admin: false, limited: true, busy: true };
  try {
    var cache = CacheService.getScriptCache();
    var K = { dev: 'fl_adm_' + LinesCore.sha256('dev:' + str_(req.device).slice(0, 120)).slice(0, 32), all: 'fl_adm_all', long: 'fl_adm_long' };
    if (failGet_(cache, K.long, LOCK_WINDOW_SEC).n >= ADMIN_FAILS_LONG) return { admin: false, limited: true };
    var d = failGet_(cache, K.dev);
    if (d.n >= ADMIN_FAILS_PER_DEVICE || failGet_(cache, K.all).n >= ADMIN_FAILS_GLOBAL) return { admin: false, limited: true };
    var pin = str_(props.getProperty('ADMIN_PIN'));
    if (pin && safeEq_(given, pin)) return { admin: true, limited: false };
    var h = LinesCore.sha256('pin:' + given.slice(0, 64)).slice(0, 16), out = { admin: false, limited: false, failed: true };
    if (d.last === h) return out;
    d.last = h;
    failBump_(cache, K.dev, d);
    failBump_(cache, K.all, failGet_(cache, K.all));
    var until = longBump_(cache, K.long, h, ADMIN_FAILS_LONG);
    if (until) out.locked = until;
    return out;
  } finally {
    lk.releaseLock();
  }
}
/* лічильник невдалих спроб: {n — скільки, t — початок вікна (мс), last — відбиток останньої спроби}; win — довжина
   вікна, с (типово ADMIN_WINDOW_SEC). Вікно минуло або запису немає — новий лічильник */
function failGet_(cache, key, win) {
  var o = null, now = Date.now(), ms = (win || ADMIN_WINDOW_SEC) * 1000;
  try { var raw = cache.get(key); o = raw ? JSON.parse(raw) : null; } catch (e) { o = null; }
  if (!o || typeof o.n !== 'number' || typeof o.t !== 'number' || now - o.t >= ms) return { n: 0, t: now, last: '' };
  return o;
}
function failBump_(cache, key, o, win) {
  o.n++;
  var left = Math.max(1, Math.ceil((o.t + (win || ADMIN_WINDOW_SEC) * 1000 - Date.now()) / 1000));
  try { cache.put(key, JSON.stringify(o), left); } catch (e) { /* кеш недоступний — без обмеження */ }
}

/* порівняння без раннього виходу (токен, PIN) */
function safeEq_(a, b) {
  a = str_(a); b = str_(b);
  if (!a || !b) return false;
  var diff = a.length ^ b.length;
  for (var i = 0; i < b.length; i++) diff |= (i < a.length ? a.charCodeAt(i) : 0) ^ b.charCodeAt(i);
  return diff === 0;
}

/* _notify з відповіді (і з результатів пакета) — вилучаємо, щоб не йшли клієнту */
function takeNotify_(r) {
  var out = [];
  if (!r || typeof r !== 'object') return out;
  if (r._notify) { out = out.concat(r._notify); delete r._notify; }
  if (Array.isArray(r.results)) {
    r.results.forEach(function (x) {
      if (x && x.data && x.data._notify) { out = out.concat(x.data._notify); delete x.data._notify; }
    });
  }
  return out;
}

/* після успішного запису: зміна години звіту / поясу → тригер і пояс таблиці; зміна адреси довідника → примітка
   на аркуші «Персонал» */
function afterWrite_(action, req, store, app) {
  if (action !== 'settings_save' || !req.values || typeof req.values !== 'object') return;
  var v = req.values;
  if (has_(v, 'staff_source')) staffNoteSafe_(store, app);
  if (!has_(v, 'digest_hour') && !has_(v, 'tz')) return;
  var S = app.settings();
  try { syncTriggers_(S, false); } catch (e) { console.warn('Тригер звіту не оновлено: ' + errText_(e)); }
  try { retimeZone_(store, S.tz); } catch (e) { console.error('Пояс таблиці не змінено: ' + errText_(e)); }
}

/* пояс таблиці → tz, зберігши моменти часу. Sheets зберігає дату-час як «настінний» час у поясі
   таблиці, тож проста зміна поясу зсунула б усі записані дати на різницю поясів. Тому: читаємо
   стовпці дат (моменти за старим поясом) → змінюємо пояс → записуємо ті самі Date назад
   (формули й текст у клітинках лишаються). Виклик — під блокуванням. */
function retimeZone_(store, tz) {
  var ss = store.ss;
  if (!tz || ss.getSpreadsheetTimeZone() === tz) return 0;
  var jobs = [];
  LinesCore.TABLES.forEach(function (t) {
    var sh = store.sheet_(t);
    if (!sh) return;
    var h = store.head_(t), last = sh.getLastRow();
    if (last < 2) return;
    h.known.forEach(function (kc) {
      if (kc.c.base !== 'date') return;
      var rng = sh.getRange(2, kc.col, last - 1, 1), vals = rng.getValues(), any = false;
      for (var i = 0; i < vals.length && !any; i++) if (isDate_(vals[i][0])) any = true;
      if (any) jobs.push({ rng: rng, vals: vals, fx: rng.getFormulas() });
    });
  });
  ss.setSpreadsheetTimeZone(tz);
  jobs.forEach(function (j) {
    j.rng.setValues(j.vals.map(function (row, i) { return [j.fx[i][0] || keepCell_(row[0])]; }));
  });
  store.forget_();
  return jobs.length;
}

/* =====================================================================
   Листи: надсилання через MailApp + журнал «Сповіщення» (ключ — захист від повторів)
   list: [{key, kind, to:[emails], subject, html, text}]; opt.force — надіслати попри ключ
   ===================================================================== */
function deliver_(store, app, list, opt) {
  opt = opt || {};
  var idx = noticeIndex_(store), rows = [], out = [], quota = null;
  (list || []).forEach(function (n) {
    if (!n) return;
    var key = str_(n.key);
    if (key && !opt.force && idx.sent[key]) { out.push({ key: key, status: 'duplicate', error: '', to: [] }); return; }
    var to = LinesCore.util.toEmails(n.to).filter(LinesCore.util.isEmail);
    var status = 'sent', error = '';
    if (!to.length) {
      status = 'error';
      error = 'Немає отримувачів: заповніть ' + mailWhere_(app);
    } else {
      if (quota === null) quota = mailQuota_();
      if (quota < to.length) {
        status = 'error';
        error = 'Вичерпано денний ліміт листів Google (залишок: ' + quota + ')';
      } else {
        try {
          MailApp.sendEmail({ to: to.join(','), subject: String(n.subject || MAIL_NAME).slice(0, 250),
            htmlBody: String(n.html || ''), body: String(n.text || n.subject || ''), name: MAIL_NAME });
          quota -= to.length;
        } catch (e) {
          status = 'error';
          error = 'Помилка надсилання: ' + errText_(e);
        }
      }
    }
    if (status === 'sent' && key) idx.sent[key] = 1;
    var seenKey = key + '|' + status + '|' + error;
    // невдача з тією самою причиною вже в журналі — не дублюємо рядок (повторна спроба — наступного разу)
    if (status !== 'sent' && key && idx.seen[seenKey]) { out.push({ key: key, status: status, error: error, to: to, logged: false }); return; }
    idx.seen[seenKey] = 1;
    rows.push({ key: key, kind: n.kind, to: to, subject: n.subject, status: status, error: error });
    out.push({ key: key, status: status, error: error, to: to });
  });
  if (rows.length) app.logNotices(rows);
  return out;
}
/* де задати отримувачів листів (для повідомлень); app — щоб підказати про довідник, якщо персонал ведеться з нього */
function mailWhere_(app) {
  if (app && app.settings().staff_source) {
    return '«manager_emails» на аркуші «' + LinesCore.SCHEMA.settings.sheet + '» або email у довіднику персоналу ' +
      'людям, чия роль чи посада є в параметрі «roles_notify»';
  }
  return '«manager_emails» на аркуші «' + LinesCore.SCHEMA.settings.sheet + '» або «Email» працівника з посадою «' +
    LinesCore.LABELS.role.manager + '» на аркуші «' + LinesCore.SCHEMA.staff.sheet + '»';
}
/* отримувачі щоденного звіту без побудови самого звіту — ті самі, що в ядрі: «manager_emails» і люди з
   «Персонал» (вручну — роль «Керівник»; з довідника — ролі з «roles_notify») */
function digestTo_(app) {
  return app.recipients('digest');
}
function noticeIndex_(store) {
  var sent = {}, seen = {};
  store.all('notices').forEach(function (r) {
    var n = LinesCore.norm('notices', r);
    if (!n.key) return;
    if (n.status === 'sent') sent[n.key] = 1;
    seen[n.key + '|' + n.status + '|' + n.error] = 1;
  });
  return { sent: sent, seen: seen };
}
function mailQuota_() {
  try { return MailApp.getRemainingDailyQuota(); } catch (e) { return Infinity; }
}

/* =====================================================================
   Середовище для ядра: час через Utilities (часовий пояс заводу), id через getUuid, секрет підпису
   ===================================================================== */
function gasEnv_() {
  var okTz = {}, C = { key: {}, start: {}, part: {} }, nC = 0;
  var secret = authSecret_();
  function checkTz(tz) {
    if (!has_(okTz, tz)) okTz[tz] = tzKnown_(tz);
    if (!okTz[tz]) throw new Error('Невідомий часовий пояс: ' + tz);
  }
  /* кеш викликів Utilities на одне виконання (обмежений за розміром) */
  function memo(kind, k, fn) {
    if (has_(C[kind], k)) return C[kind][k];
    if (++nC > 20000) { C = { key: {}, start: {}, part: {} }; nC = 1; }
    return (C[kind][k] = fn());
  }
  return {
    secret: secret,
    now: function () { return new Date(); },
    uuid: function () { return Utilities.getUuid().replace(/-/g, '').slice(0, 12); },
    // ключ контролера: 32 символи з того самого джерела випадковості, що й токен доступу
    keygen: function () { return newToken_() + newToken_().slice(0, 8); },
    // межі доби припадають на цілі хвилини — кеш за хвилиною точний
    dayKey: function (d, tz) {
      checkTz(tz);
      return memo('key', tz + '|' + Math.floor(d.getTime() / 60000), function () { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); });
    },
    dayStart: function (key, tz) {
      checkTz(tz);
      return new Date(memo('start', tz + '|' + key, function () {
        return Utilities.parseDate(key + ' 00:00:00', tz, 'yyyy-MM-dd HH:mm:ss').getTime();
      }));
    },
    parts: function (d, tz) {
      checkTz(tz);
      var s = memo('part', tz + '|' + Math.floor(d.getTime() / 1000), function () { return Utilities.formatDate(d, tz, 'yyyy-MM-dd HH:mm:ss'); });
      return { y: +s.slice(0, 4), m: +s.slice(5, 7), d: +s.slice(8, 10), H: +s.slice(11, 13), M: +s.slice(14, 16), S: +s.slice(17, 19) };
    }
  };
}
/* Секрет підпису — властивість скрипту AUTH_SECRET (64 шістнадцяткові символи): ним ключуються хеші PIN на аркуші
   «Персонал» і підписуються токени входу працівників. Створюється сам за першої потреби (не лише в setup) — під
   блокуванням скрипту, щоб два одночасні запити не створили два різні секрети. Ніде не показується, не повертається
   й не потрапляє в журнал. Новий секрет скасовує всі входи, а хеші PIN треба перезаписати з довідника (secretSync_).
   Виклик — поза блокуванням сховища (gasEnv_ створюють до store.lock); якщо це виконання блокування вже тримає,
   вдруге його не беремо й не звільняємо */
function authSecret_() {
  var props = PropertiesService.getScriptProperties(), s = str_(props.getProperty('AUTH_SECRET'));
  if (AUTH_SECRET_RE.test(s)) return s;
  var lk = null;
  if (LOCK_HELD_ === 0) {
    lk = LockService.getScriptLock();
    if (!lk.tryLock(LOCK_WAIT_MS)) throw LinesCore.util.AppError('LOCKED');
  }
  try {
    s = str_(props.getProperty('AUTH_SECRET'));          // поки чекали блокування — секрет міг створити інший запит
    if (!AUTH_SECRET_RE.test(s)) {
      if (s) console.warn('Властивість AUTH_SECRET мала некоректний вигляд — створено новий секрет (входи працівників скасовано)');
      s = randomBytes_(32).map(function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
      props.setProperty('AUTH_SECRET', s);
      AUTH_FRESH_ = true;
    }
  } finally {
    if (lk) lk.releaseLock();
  }
  return s;
}
/* У цьому виконанні створено новий AUTH_SECRET (уперше після оновлення до 1.2 або властивість видалили): хеші PIN на
   аркуші «Персонал» підписані попереднім секретом і вже не збігаються — одразу оновлюємо персонал з довідника (якщо
   його підключено). Не вдалося — причина в журналі та в staff_sync_note; щогодинна задача спробує знову */
function secretSync_(store, app) {
  if (!AUTH_FRESH_) return;
  AUTH_FRESH_ = false;
  try {
    if (!app.settings().staff_source) return;
    syncStaff_(store, app);
    console.log('Створено новий AUTH_SECRET — персонал оновлено з довідника');
  } catch (e) {
    console.error('Створено новий AUTH_SECRET, але персонал із довідника не оновлено: ' + errText_(e));
  }
}

/* =====================================================================
   Довідник персоналу підприємства (окрема Google-таблиця)
   ===================================================================== */

/* Прочитати довідник: адреса — S.staff_source (посилання або ID), аркуші — S.staff_ref_employees і
   S.staff_ref_positions → {employees, positions — значення аркушів цілком; id, sheets — звідки прочитано}.
   Єдине місце, де сервер відкриває чужу таблицю (openById), і лише для читання.
   УВАГА: рядки довідника містять особисті дані (телефони, дати народження, паролі, PIN). Їх не можна ні записувати
   в журнал, ні повертати клієнту, ні зберігати: прочитане йде тільки в app.importStaff, який бере дозволені стовпці,
   а PIN одразу перетворює на ключований хеш. Про помилки в журнал — лише текст помилки.
   Помилки — AppError BAD_REQUEST із текстом для керівника */
function readStaffRef_(S) {
  var bad = function (text) { return LinesCore.util.AppError('BAD_REQUEST', text); };
  var id = LinesCore.util.sheetId(S.staff_source);
  if (!id) throw bad('Адресу довідника персоналу не розпізнано — вкажіть посилання на Google-таблицю довідника або її ID');
  var names = [str_(S.staff_ref_employees), str_(S.staff_ref_positions)], ss;
  try {
    ss = SpreadsheetApp.openById(id);
  } catch (e) {
    var why = errText_(e);
    console.warn('Довідник персоналу не відкрито: ' + why);
    if (/is missing|deleted|permission|read access|not found|could be found|openById/i.test(why)) {
      throw bad('Не вдалося відкрити довідник персоналу: таблицю не знайдено або до неї немає доступу. Перевірте адресу ' +
        'й надайте право перегляду обліковому запису, від імені якого працює скрипт (власник розгортання веб-застосунку)');
    }
    throw bad('Не вдалося відкрити довідник персоналу (збій Google Таблиць) — спробуйте ще раз за хвилину. Якщо повторюється — ' +
      'перевірте адресу довідника й право перегляду для облікового запису, від імені якого працює скрипт');
  }
  var out = { id: id, sheets: names };
  ['employees', 'positions'].forEach(function (key, i) {
    var sh = names[i] ? ss.getSheetByName(names[i]) : null;
    if (!sh) {
      throw bad('У довіднику персоналу немає аркуша «' + names[i] + '». Перевірте назви аркушів у налаштуваннях ' +
        '(staff_ref_employees, staff_ref_positions)');
    }
    out[key] = sh.getDataRange().getValues();
  });
  return out;
}
/* прочитати довідник; не вдалося — причина записується в налаштування (staff_sync_note, під блокуванням), помилка — далі */
function readRefNoted_(store, app, S) {
  try {
    return readStaffRef_(S);
  } catch (e) {
    var msg = errText_(e);
    try { store.lock(function () { app.staffSyncFailed(msg); }); } catch (e2) { console.warn('Причину не записано в налаштування: ' + errText_(e2)); }
    throw e;
  }
}
/* Оновити аркуш «Персонал» з довідника: читання — поза блокуванням, запис (app.importStaff) — під ним.
   → підсумок importStaff; помилка (довідник не прочитано, немає стовпця …) — AppError, причина вже в staff_sync_note */
function syncStaff_(store, app, opts) {
  var S = app.settings();
  if (!S.staff_source) throw LinesCore.util.AppError('BAD_REQUEST', REF_OFF_MSG);
  var ref = readRefNoted_(store, app, S);
  return store.lock(function () {
    if (!refSame_(ref, refAddr_(app.settings()))) throw LinesCore.util.AppError('BAD_REQUEST', REF_MOVED_MSG);
    var sum = app.importStaff(ref, opts);
    staffNoteSafe_(store, app);
    return sum;
  });
}
/* підсумок синхронізації без імен і зауважень — для журналу виконання та результатів задач */
function syncBrief_(s) {
  return { ok: true, total: s.total, active: s.active, added: s.added, updated: s.updated, deactivated: s.deactivated,
    with_pin: s.with_pin, can_use: s.can_use, can_admin: s.can_admin, issues: s.issues_total };
}
/* підсумок синхронізації для вікна меню: числа та перші кілька зауважень (PIN у зауваженнях не буває) */
function syncText_(s) {
  var t = 'Активних працівників: ' + s.active + ' (рядків у довіднику: ' + s.total + ').' +
    '\nЗ PIN: ' + s.with_pin + '.' +
    '\nМожуть працювати на планшетах ліній: ' + s.can_use + '.' +
    '\nМожуть відкривати «Керівництво» (власним PIN): ' + s.can_admin + '.' +
    '\nДодано: ' + s.added + ', змінено: ' + s.updated + ', вимкнено: ' + s.deactivated + '.';
  if (!s.can_use) t += '\nУвага: ніхто не має ролі для роботи на лініях — перевірте параметр «roles_use».';
  if (!s.can_admin) t += '\nУвага: ніхто не має ролі для «Керівництва» — перевірте параметр «roles_admin» (доти діє лише аварійний PIN).';
  var list = s.issues || [];
  if (s.issues_total) {
    t += '\n\nЗауваження до довідника (' + s.issues_total + '):';
    list.slice(0, REF_ISSUES_SHOWN).forEach(function (x) { t += '\n• ' + (x.name || x.emp_id || 'рядок') + ': ' + x.text; });
    if (s.issues_total > REF_ISSUES_SHOWN) {
      t += '\n… і ще ' + (s.issues_total - REF_ISSUES_SHOWN) + '. Повний перелік — у застосунку: «Керівництво → Персонал».';
    }
  }
  return t;
}
/* Примітка на заголовку «ID» аркуша «Персонал»: у режимі довідника — що список веде довідник і тут редагують лише
   «Лінії»; у ручному режимі примітки немає */
function staffNote_(store, app) {
  var sh = store.sheet_('staff');
  if (!sh) return;
  var col = store.head_('staff').map.id;
  if (!col) return;
  var want = app.settings().staff_source ? NOTE_STAFF_REF : '', cell = sh.getRange(1, col);
  if (String(cell.getNote() || '') !== want) cell.setNote(want);
}
function staffNoteSafe_(store, app) {
  try { staffNote_(store, app); } catch (e) { console.warn('Примітку аркуша «Персонал» не оновлено: ' + errText_(e)); }
}

/* Utilities.formatDate мовчки підставляє GMT для невідомого поясу (напр. старі дані без
   Europe/Kyiv) — тоді ядро перейде на синонім (Europe/Kiev). Пояс вважаємо відомим, якщо це
   UTC/GMT або якщо взимку чи влітку зсув не нульовий. */
function tzKnown_(tz) {
  if (typeof tz !== 'string' || !/^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+)*$/.test(tz)) return false;
  if (/^(Etc\/)?(UTC|GMT|UCT|Zulu|Universal|Greenwich)([+-]0)?$/i.test(tz)) return true;
  var y = new Date().getUTCFullYear();
  try {
    return Utilities.formatDate(new Date(Date.UTC(y, 0, 15, 12)), tz, 'Z') !== '+0000' ||
      Utilities.formatDate(new Date(Date.UTC(y, 6, 15, 12)), tz, 'Z') !== '+0000';
  } catch (e) { return false; }
}

/* =====================================================================
   SheetStore — сховище ядра поверх аркушів Google-таблиці
   Стовпці знаходяться за текстом заголовка (порядок довільний, чужі стовпці не чіпаємо),
   кеш аркушів / заголовків / довідників — на одне виконання (новий SheetStore на кожен запит).
   ===================================================================== */
function SheetStore(ss) {
  if (!(this instanceof SheetStore)) return new SheetStore(ss);
  this.ss = ss || SpreadsheetApp.getActiveSpreadsheet();
  this.S = LinesCore.SCHEMA;
  this.sheets_ = {};                     // t → Sheet | null
  this.heads_ = {};                      // t → відповідність стовпців
  this.rows_ = {};                       // t → сирі рядки довідника (кеш)
  this.rowAt_ = {};                      // t → {id: номер рядка} для кешованого довідника
  this.last_ = {};                       // t → getLastRow()
  this.tail_ = {};                       // t → прочитаний низ журналу (since): {top, objs, tsv, full, g*}
  this.seen_ = {};                       // t → {ключ: номер рядка} — рядки, знайдені findBy (для update)
  this.cbPending_ = {};                  // t → {sh, from, to}: прапорці для рядків, доданих під блокуванням
  this.depth_ = 0;
  this.created_ = [];
  this.added_ = {};                      // t → коди стовпців, дописаних у вже наявний аркуш (ensureTable_)
  this.cbRule_ = null;
}

SheetStore.prototype.sheet_ = function (t) {
  if (!has_(this.sheets_, t)) this.sheets_[t] = this.ss.getSheetByName(this.S[t].sheet);
  return this.sheets_[t];
};
SheetStore.prototype.lastRow_ = function (t, sh) {
  if (!has_(this.last_, t)) this.last_[t] = sh.getLastRow();
  return this.last_[t];
};
/* скинути кеш даних (після зміни схеми / на вході в блокування) */
SheetStore.prototype.forget_ = function (t) {
  if (t) { delete this.rows_[t]; delete this.rowAt_[t]; delete this.last_[t]; delete this.tail_[t]; delete this.seen_[t]; return; }
  this.rows_ = {}; this.rowAt_ = {}; this.last_ = {}; this.tail_ = {}; this.seen_ = {};
};

/* заголовки: точний текст → текст без регістру/зайвих пробілів/різних апострофів → код стовпця (k) */
SheetStore.prototype.head_ = function (t) {
  if (this.heads_[t]) return this.heads_[t];
  var sc = this.S[t], sh = this.sheet_(t);
  var h = { map: {}, cols: {}, width: 0, known: [], maxKnown: 0 };
  if (sh) {
    var w = sh.getLastColumn();
    if (w > 0) {
      var hdr = sh.getRange(1, 1, 1, w).getValues()[0], exact = {}, loose = {}, used = {};
      h.width = w;
      for (var i = 0; i < hdr.length; i++) {
        var s = String(hdr[i] === null || hdr[i] === undefined ? '' : hdr[i]).trim();
        if (!s) continue;
        if (!has_(exact, s)) exact[s] = i + 1;
        var n = headNorm_(s);
        if (!has_(loose, n)) loose[n] = i + 1;
      }
      var pick = function (c, col) { if (col && !used[col]) { used[col] = 1; h.map[c.k] = col; } };
      sc.cols.forEach(function (c) { pick(c, exact[c.t] || loose[headNorm_(c.t)]); });
      sc.cols.forEach(function (c) { if (!h.map[c.k]) pick(c, loose[headNorm_(c.k)]); });
    }
  }
  sc.cols.forEach(function (c) {
    h.cols[c.k] = c;
    if (h.map[c.k]) { h.known.push({ k: c.k, col: h.map[c.k], c: c }); h.maxKnown = Math.max(h.maxKnown, h.map[c.k]); }
  });
  h.known.sort(function (a, b) { return a.col - b.col; });
  this.heads_[t] = h;
  return h;
};

SheetStore.prototype.cacheable_ = function (t) { return this.S[t].kind === 'config'; };

/* рядок аркуша → сирий обʼєкт {k: значення}; порожній рядок → null */
SheetStore.prototype.rowObj_ = function (h, row) {
  var o = {}, blank = true;
  for (var i = 0; i < h.known.length; i++) {
    var x = h.known[i], v = row[x.col - 1];
    if (v === undefined || v === null) v = '';
    o[x.k] = v;
    if (v !== '' && v !== false) blank = false;
  }
  return blank ? null : o;
};

SheetStore.prototype.all = function (t) {
  if (this.rows_[t]) return this.rows_[t].map(copy_);
  var sh = this.sheet_(t);
  if (!sh) return [];
  var cfg = this.cacheable_(t), tl = this.tail_[t];
  if (tl && tl.full && !cfg) return tl.objs.filter(Boolean).map(copy_);
  var h = this.head_(t), pk = this.S[t].pk, out = [], at = {}, objs = [], tsv = [];
  var last = h.maxKnown ? this.lastRow_(t, sh) : 0, tc = h.map.ts;
  if (last >= 2) {
    var vals = sh.getRange(2, 1, last - 1, h.maxKnown).getValues();
    for (var i = 0; i < vals.length; i++) {
      var o = this.rowObj_(h, vals[i]);
      if (tc) { objs.push(o); tsv.push(vals[i][tc - 1]); }
      if (!o) continue;
      out.push(o);
      var id = pk ? keyStr_(o[pk]) : '';
      if (id && !has_(at, id)) at[id] = i + 2;
    }
  }
  if (cfg && h.maxKnown) {
    this.rows_[t] = out;
    this.rowAt_[t] = at;
    return out.map(copy_);
  }
  if (tc && h.maxKnown) {
    // журнал прочитано цілком — це й повний хвіст для since()
    this.tail_[t] = { top: 2, objs: objs, tsv: tsv, full: true, gMax: -Infinity, gMin: Infinity, gDated: 0, gText: false, tMax: -Infinity };
    return out.map(copy_);
  }
  return out;
};

/* рядки з ts >= date (у порядку аркуша); текст у «Час» — теж віддаємо ядру, рядки без часу — ні.
   Читаємо лише низ журналу (tail_): можуть потрапити й старші рядки — ядро їх відфільтрує */
SheetStore.prototype.since = function (t, date) {
  var b = isDate_(date) ? date.getTime() : (typeof date === 'number' ? date : NaN);
  if (!isFinite(b)) return this.all(t);
  var sh = this.sheet_(t);
  if (!sh) return [];
  var h = this.head_(t);
  if (!h.map.ts) return this.all(t);
  var tl = this.tailTo_(t, sh, h, b), out = [];
  for (var i = 0; i < tl.objs.length; i++) {
    var o = tl.objs[i], ts = tl.tsv[i];
    if (!o) continue;
    if (isDate_(ts)) { if (!(ts.getTime() >= b)) continue; }
    else if (ts === '' || ts === null || ts === undefined) continue;
    out.push(copy_(o));
  }
  return out;
};

/* низ журналу, достатній для межі b: знизу вгору, доки верхні CHUNK_ROWS прочитаних рядків не стануть
   цілком старшими за межу (є дати, усі < b, без тексту в «Час»). Перша порція — CHUNK_ROWS рядків; якщо
   межа ще вище за неї — наступна одразу на стільки рядків, скільки до межі за щільністю вже прочитаного
   (+20 % і CHUNK_ROWS), тож давня межа — кілька читань, а не порція на кожні CHUNK_ROWS рядків.
   Кеш — на виконання (скидається на вході в блокування): пакет операцій не перечитує ті самі рядки,
   менша межа — дочитує лише вище; insert / update оновлюють кеш */
SheetStore.prototype.tailTo_ = function (t, sh, h, b) {
  var tl = this.tail_[t], tc = h.map.ts;
  if (!tl) {
    var last = this.lastRow_(t, sh);
    tl = this.tail_[t] = { top: Math.max(2, last + 1), objs: [], tsv: [], full: last < 2,
      gMax: -Infinity, gMin: Infinity, gDated: 0, gText: false, tMax: -Infinity };
  }
  while (!tl.full && !(tl.gDated > 0 && !tl.gText && tl.gMax < b)) {
    var end = tl.top - 1, n = CHUNK_ROWS;
    if (tl.gDated > 0 && tl.gMin >= b && tl.tMax > tl.gMin) {
      n = Math.max(n, Math.ceil((tl.gMin - b) * tl.objs.length / (tl.tMax - tl.gMin) * 1.2) + CHUNK_ROWS);
    }
    var start = Math.max(2, end - n + 1);
    var vals = sh.getRange(start, 1, end - start + 1, h.maxKnown).getValues();
    // g* — лише верхні CHUNK_ROWS рядків прочитаного (за ними — умова зупинки й оцінка відстані до межі)
    var objs = new Array(vals.length), tsv = new Array(vals.length), guard = Math.min(vals.length, CHUNK_ROWS);
    var gMax = -Infinity, gMin = Infinity, gDated = 0, gText = false;
    for (var i = 0; i < vals.length; i++) {
      var ts = vals[i][tc - 1];
      tsv[i] = ts;
      objs[i] = this.rowObj_(h, vals[i]);
      if (isDate_(ts)) {
        var ms = ts.getTime();
        if (ms > tl.tMax) tl.tMax = ms;
        if (i < guard) { gDated++; if (ms > gMax) gMax = ms; if (ms < gMin) gMin = ms; }
      } else if (i < guard && ts !== '' && ts !== null && ts !== undefined) gText = true;
    }
    tl.objs = objs.concat(tl.objs);
    tl.tsv = tsv.concat(tl.tsv);
    tl.top = start;
    tl.full = start <= 2;
    tl.gMax = gMax; tl.gMin = gMin; tl.gDated = gDated; tl.gText = gText;
  }
  return tl;
};

/* необовʼязковий метод сховища для ядра (давній запис журналу за ID, відповіді чек-листа за ID чек-листа):
   сирі рядки, де стовпець col дорівнює value (текст без пробілів по краях), у порядку аркуша.
   Читаємо лише цей стовпець (над прочитаним низом журналу; сам низ — з кешу tail_), далі — лише знайдені
   рядки: близькі — одним діапазоном. null — немає аркуша чи стовпця (ядро обійде читанням вікна / журналу).
   Номери знайдених рядків за ключем запамʼятовуються: update() їх уже не шукає */
SheetStore.prototype.findBy = function (t, col, value) {
  var v = str_(value), sh = v ? this.sheet_(t) : null;
  if (!sh) return null;
  var h = this.head_(t), c = h.map[col];
  if (!c) return null;
  var tl = this.tail_[t], pk = this.S[t].pk, upto = tl ? tl.top - 1 : this.lastRow_(t, sh);
  var seen = this.seen_[t] || (this.seen_[t] = {}), hits = [], out = [], i;
  if (upto >= 2) {
    var cv = sh.getRange(2, c, upto - 1, 1).getValues();
    for (i = 0; i < cv.length; i++) if (keyStr_(cv[i][0]) === v) hits.push(i + 2);
  }
  // пошук за ключем переглянув увесь стовпець — перший знайдений рядок точно перший із цим ключем
  var byPk = col === pk, first = true;
  var keep = function (o, r) {
    out.push(o);
    var id = pk ? keyStr_(o[pk]) : '';
    if (id && (byPk ? first : !has_(seen, id))) seen[id] = r;
    first = false;
  };
  for (i = 0; i < hits.length;) {
    var j = i;
    while (j + 1 < hits.length && hits[j + 1] - hits[j] <= FIND_GAP_ROWS) j++;
    var r0 = hits[i], vals = sh.getRange(r0, 1, hits[j] - r0 + 1, h.maxKnown).getValues();
    for (; i <= j; i++) {
      var o = this.rowObj_(h, vals[hits[i] - r0]);
      if (o) keep(o, hits[i]);
    }
  }
  if (tl) {
    for (i = 0; i < tl.objs.length; i++) {
      var x = tl.objs[i];
      if (x && keyStr_(x[col]) === v) keep(copy_(x), tl.top + i);
    }
  }
  return out;
};

/* додати рядки в кінець — одним setValues */
SheetStore.prototype.insert = function (t, rows) {
  rows = rows || [];
  if (!rows.length) return 0;
  var sh = this.ensureTable_(t, false), h = this.head_(t), width = h.maxKnown, data = new Array(rows.length);
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i], a = new Array(width);
    for (var j = 0; j < width; j++) a[j] = '';
    for (var x = 0; x < h.known.length; x++) {
      var kc = h.known[x];
      if (has_(r, kc.k)) a[kc.col - 1] = cellOut_(kc.c, r[kc.k]);
    }
    data[i] = a;
  }
  var start = Math.max(2, this.lastRow_(t, sh) + 1);
  growRows_(sh, start + rows.length - 1, h);
  this.textCols_(sh, h, start, rows.length);
  sh.getRange(start, 1, rows.length, width).setValues(data);
  this.last_[t] = start + rows.length - 1;
  this.checkboxes_(sh, h, start, rows.length, t);
  var cache = this.rows_[t], at = this.rowAt_[t], pk = this.S[t].pk, tl = this.tail_[t], tc = h.map.ts;
  if ((cache && at) || tl) {
    data.forEach(function (a, n) {
      var o = {};
      h.known.forEach(function (kc) { o[kc.k] = cellBack_(kc.c, a[kc.col - 1]); });
      if (tl) { tl.objs.push(copy_(o)); tl.tsv.push(tc ? o.ts : ''); }
      if (!cache || !at) return;
      cache.push(o);
      var id = pk ? keyStr_(o[pk]) : '';
      if (id && !has_(at, id)) at[id] = start + n;
    });
  }
  return rows.length;
};

/* patches: [{<pk>: id, …поля}] — перший рядок із таким ключем. Номер рядка — з кешу довідника
   або одним читанням стовпця ключа. Кілька клітинок — окремими записами без читання;
   багато близьких рядків — одним діапазоном (значення й формули сусідніх клітинок зберігаються) */
SheetStore.prototype.update = function (t, patches) {
  patches = patches || [];
  if (!patches.length) return 0;
  var pk = this.S[t].pk || 'id';
  var sh = this.ensureTable_(t, false), h = this.head_(t), pcol = h.map[pk];
  if (!pcol) return 0;
  var at = this.rowAt_[t] || this.rowsOf_(t, sh, pcol, pk, patches);
  var secret = {};
  h.known.forEach(function (kc) { if (kc.c.secret) secret[kc.col] = 1; });
  var byRow = {}, rowList = [], n = 0;
  patches.forEach(function (p) {
    var row = at[keyStr_(p && p[pk])];
    if (!row) return;
    n++;
    var cells = byRow[row];
    if (!cells) { cells = byRow[row] = {}; rowList.push(row); }
    for (var k in p) if (has_(p, k) && k !== pk && h.map[k]) cells[h.map[k]] = cellOut_(h.cols[k], p[k]);
  });
  rowList.sort(function (a, b) { return a - b; });
  var groups = [], g = null;
  rowList.forEach(function (r) {
    if (!g || r - g.to > UPDATE_GAP_ROWS) { g = { from: r, to: r, rows: [], runs: 0 }; groups.push(g); }
    g.to = r;
    g.rows.push(r);
    g.runs += cellRuns_(byRow[r]).length;
  });
  groups.forEach(function (gr) {
    if (gr.runs <= UPDATE_MAX_RUNS) {
      gr.rows.forEach(function (r) {
        for (var c in byRow[r]) if (secret[c]) sh.getRange(r, +c).setNumberFormat('@');
        cellRuns_(byRow[r]).forEach(function (run) { sh.getRange(r, run.col, 1, run.vals.length).setValues([run.vals]); });
      });
      return;
    }
    var c1 = Infinity, c2 = 0;
    gr.rows.forEach(function (r) { for (var c in byRow[r]) { var ci = +c; if (ci < c1) c1 = ci; if (ci > c2) c2 = ci; } });
    if (!c2) return;
    var rng = sh.getRange(gr.from, c1, gr.to - gr.from + 1, c2 - c1 + 1);
    var vals = rng.getValues(), fx = rng.getFormulas();
    var out = vals.map(function (row, ri) {
      // текст сусідніх клітинок знову захищаємо; PIN (формат '@') — як є, без апострофа
      return row.map(function (v, ci) { return fx[ri][ci] ? fx[ri][ci] : secret[c1 + ci] ? v : keepCell_(v); });
    });
    gr.rows.forEach(function (r) { var cells = byRow[r]; for (var c in cells) out[r - gr.from][+c - c1] = cells[c]; });
    for (var sc in secret) if (+sc >= c1 && +sc <= c2) sh.getRange(gr.from, +sc, gr.to - gr.from + 1, 1).setNumberFormat('@');
    rng.setValues(out);
  });
  var cache = this.rows_[t], tl = this.tail_[t];
  var put = function (o, p) {
    for (var k in p) if (has_(p, k) && k !== pk && h.map[k]) o[k] = cellBack_(h.cols[k], cellOut_(h.cols[k], p[k]));
  };
  if (cache) {
    patches.forEach(function (p) {
      var id = keyStr_(p && p[pk]);
      for (var ci = 0; ci < cache.length; ci++) {
        if (keyStr_(cache[ci][pk]) !== id) continue;
        put(cache[ci], p);
        break;
      }
    });
  }
  if (tl) {
    patches.forEach(function (p) {
      var i = (at[keyStr_(p && p[pk])] || 0) - tl.top;
      if (i < 0 || i >= tl.objs.length || !tl.objs[i]) return;
      put(tl.objs[i], p);
      if (h.map.ts && has_(p, 'ts')) tl.tsv[i] = tl.objs[i].ts;
    });
  }
  return n;
};

/* номери рядків за ключем (перший рядок із ключем): з прочитаного низу журналу (tail_) і знайдених
   findBy (seen_), а чого там немає — одним читанням стовпця ключа вище низу (без tail_ — усього стовпця) */
SheetStore.prototype.rowsOf_ = function (t, sh, pcol, pk, patches) {
  var tl = this.tail_[t], seen = this.seen_[t], at = {}, i, id;
  if (seen) for (id in seen) if (has_(seen, id)) at[id] = seen[id];
  if (tl) {
    for (i = 0; i < tl.objs.length; i++) {
      id = tl.objs[i] ? keyStr_(tl.objs[i][pk]) : '';
      if (id && !has_(at, id)) at[id] = tl.top + i;
    }
  }
  if (tl || seen) {
    var miss = patches.some(function (p) { return !has_(at, keyStr_(p && p[pk])); });
    if (!miss) return at;
  }
  var upto = tl ? tl.top - 1 : this.lastRow_(t, sh);
  if (upto < 2) return at;
  var ids = sh.getRange(2, pcol, upto - 1, 1).getValues(), above = {};
  for (i = 0; i < ids.length; i++) {
    id = keyStr_(ids[i][0]);
    if (id && !has_(above, id)) above[id] = i + 2;
  }
  for (id in above) if (has_(above, id)) at[id] = above[id];
  return at;
};
/* клітинки рядка {стовпець: значення} → суцільні відрізки [{col, vals}] */
function cellRuns_(cells) {
  var cols = Object.keys(cells).map(Number).sort(function (a, b) { return a - b; }), runs = [], cur = null;
  cols.forEach(function (c) {
    if (cur && c === cur.col + cur.vals.length) cur.vals.push(cells[c]);
    else { cur = { col: c, vals: [cells[c]] }; runs.push(cur); }
  });
  return runs;
}

/* заміна всіх рядків (напр. «План ППР») */
SheetStore.prototype.replace = function (t, rows) {
  rows = rows || [];
  var sh = this.ensureTable_(t, false), h = this.head_(t), width = h.maxKnown;
  var last = this.lastRow_(t, sh), w = Math.max(width, sh.getLastColumn());
  if (last >= 2 && w > 0) sh.getRange(2, 1, last - 1, w).clearContent();
  this.forget_(t);
  delete this.cbPending_[t];
  this.last_[t] = 1;
  if (!rows.length) return 0;
  var data = rows.map(function (r) {
    var a = new Array(width);
    for (var j = 0; j < width; j++) a[j] = '';
    h.known.forEach(function (kc) { if (has_(r, kc.k)) a[kc.col - 1] = cellOut_(kc.c, r[kc.k]); });
    return a;
  });
  growRows_(sh, rows.length + 1, h);
  this.textCols_(sh, h, 2, rows.length);
  sh.getRange(2, 1, rows.length, width).setValues(data);
  this.last_[t] = rows.length + 1;
  this.checkboxes_(sh, h, 2, rows.length);
  return rows.length;
};

/* виключне виконання (LockService); вкладені виклики — без повторного блокування. Блокування скрипту — одне на
   виконання: якщо його вже тримає інше сховище цього ж виконання (LOCK_HELD_), вдруге не беремо й не звільняємо —
   releaseLock() відпустив би й зовнішнє */
SheetStore.prototype.lock = function (fn, waitMs) {
  if (this.depth_ > 0) {
    this.depth_++;
    try { return fn(); } finally { this.depth_--; }
  }
  var lk = null;
  if (LOCK_HELD_ === 0) {
    lk = LockService.getScriptLock();
    if (!lk.tryLock(waitMs || LOCK_WAIT_MS)) throw LinesCore.util.AppError('LOCKED');
  }
  this.depth_ = 1;
  LOCK_HELD_++;
  this.forget_();                        // прочитане до блокування могло застаріти
  try {
    return fn();
  } finally {
    this.depth_ = 0;
    try { this.flushCheckboxes_(); } catch (e) { console.warn('Прапорці не додано: ' + errText_(e)); }
    try { SpreadsheetApp.flush(); } catch (e) { /* далі все одно звільняємо */ }
    LOCK_HELD_--;
    if (lk) lk.releaseLock();
  }
};

/* усі аркуші схеми (у порядку TABLES); full — повторно застосувати оформлення до всіх стовпців */
SheetStore.prototype.ensureSchema = function (full) {
  var self = this;
  this.created_ = [];
  LinesCore.TABLES.forEach(function (t) { self.ensureTable_(t, !!full); });
  return this.created_.slice();
};

/* аркуш таблиці існує й має всі стовпці схеми (відсутні дописуються праворуч) */
SheetStore.prototype.ensureTable_ = function (t, full) {
  var sc = this.S[t], sh = this.sheet_(t), created = false;
  if (!sh) {
    sh = this.ss.insertSheet(sc.sheet, this.ss.getSheets().length);
    this.sheets_[t] = sh;
    delete this.heads_[t];
    created = true;
    this.created_.push(sc.sheet);
  }
  var h = this.head_(t);
  var add = sc.cols.filter(function (c) { return !h.map[c.k]; });
  if (add.length) {
    var at = h.width + 1;
    growCols_(sh, at + add.length - 1);
    sh.getRange(1, at, 1, add.length).setValues([add.map(function (c) { return textCell_(c.t); })]);
    if (!created) this.added_[t] = (this.added_[t] || []).concat(add.map(function (c) { return c.k; }));
    delete this.heads_[t];
    this.forget_(t);
    h = this.head_(t);
  }
  if (created || full) trimCols_(sh, h);
  if (created || full || add.length) this.format_(t, sh, h, created || full ? null : add, created);
  return sh;
};

/* оформлення: жирний закріплений заголовок, службові стовпці — сірі з приміткою,
   формат дати, випадні списки для enum (з українськими мітками), прапорці для bool */
SheetStore.prototype.format_ = function (t, sh, h, onlyCols, created) {
  var sc = this.S[t], list = onlyCols || sc.cols, self = this, maxR = sh.getMaxRows();
  if (h.maxKnown) {
    if (!onlyCols) sh.getRange(1, 1, 1, h.maxKnown).setFontWeight('bold');
    if (sh.getFrozenRows() < 1) sh.setFrozenRows(1);
  }
  var last = sh.getLastRow();
  list.forEach(function (c) {
    var col = h.map[c.k];
    if (!col) return;
    var head = sh.getRange(1, col);
    if (onlyCols) head.setFontWeight('bold');
    if (c.service) head.setBackground(SERVICE_BG).setFontColor(SERVICE_FG).setNote(c.secret ? (t === 'devices' ? NOTE_KEY_HASH : NOTE_PIN_HASH) : NOTE_SERVICE);
    else {
      head.setBackground(HEAD_BG);
      if (c.secret) head.setNote(NOTE_SECRET);
    }
    if (maxR < 2) return;
    var body = sh.getRange(2, col, maxR - 1, 1);
    // PIN — «Звичайний текст»: інакше введений у таблиці «0427» Sheets збереже числом 427
    if (c.secret) body.setNumberFormat('@');
    else if (c.base === 'date') body.setNumberFormat(t === 'plan' && c.k === 'date' ? 'dd.MM.yyyy' : 'dd.MM.yyyy HH:mm');
    else if (c.base === 'enum') {
      var labels = [], set = LinesCore.LABELS[c.set];
      for (var code in set) if (has_(set, code)) labels.push(set[code]);
      body.setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(labels, true).setAllowInvalid(true).build());
    } else if (c.base === 'bool' && !c.nullable && last >= 2) {
      // прапорці лише на рядках із даними: порожня клітинка з прапорцем = FALSE і рахується в getLastRow
      sh.getRange(2, col, last - 1, 1).setDataValidation(self.checkbox_());
    }
  });
  if (created || !onlyCols) {
    var first = h.map.id || h.map.key || h.map.date;
    if (first && sc.kind === 'log') sh.getRange(1, first).setNote(NOTE_LOG);
    if (first && t === 'plan') sh.getRange(1, first).setNote(NOTE_PLAN);
    if (created && sc.kind !== 'config') sh.setTabColor(sc.kind === 'log' ? '#8fa6c4' : '#b0b0b0');
  }
};

SheetStore.prototype.checkbox_ = function () {
  return this.cbRule_ || (this.cbRule_ = SpreadsheetApp.newDataValidation().requireCheckbox().build());
};
/* прапорці для щойно записаних рядків. Під блокуванням — один раз на таблицю при виході з нього
   (рядки пакета додаються підряд — одна перевірка даних на весь діапазон, а не на кожну операцію) */
SheetStore.prototype.checkboxes_ = function (sh, h, start, n, t) {
  var end = start + n - 1, p = t ? this.cbPending_[t] : null;
  if (t && this.depth_ > 0) {
    if (p && p.sh === sh && start <= p.to + 1 && end >= p.from - 1) { p.from = Math.min(p.from, start); p.to = Math.max(p.to, end); return; }
    if (p) this.applyCheckboxes_(t, p);
    this.cbPending_[t] = { sh: sh, from: start, to: end };
    return;
  }
  this.applyCheckboxes_(t, { sh: sh, from: start, to: end }, h);
};
SheetStore.prototype.applyCheckboxes_ = function (t, p, h) {
  var self = this;
  (h || this.head_(t)).known.forEach(function (kc) {
    if (kc.c.base === 'bool' && !kc.c.nullable) p.sh.getRange(p.from, kc.col, p.to - p.from + 1, 1).setDataValidation(self.checkbox_());
  });
};
SheetStore.prototype.flushCheckboxes_ = function () {
  var p = this.cbPending_;
  this.cbPending_ = {};
  for (var t in p) if (has_(p, t)) this.applyCheckboxes_(t, p[t]);
};
/* стовпці «Звичайний текст» (PIN): формат '@' перед записом — навіть якщо його прибрали в таблиці */
SheetStore.prototype.textCols_ = function (sh, h, start, n) {
  h.known.forEach(function (kc) { if (kc.c.secret) sh.getRange(start, kc.col, n, 1).setNumberFormat('@'); });
};

/* ------------------------------ значення клітинок ------------------------------ */

/* значення для запису в стовпець c: Date / число / логічне — як є; рядки — із захистом
   від формул і автоперетворення Sheets (див. textCell_) */
function cellOut_(c, v) {
  if (v === null || v === undefined) return '';
  // PIN: клітинка у форматі '@' (textCols_) — рядок як є; апостроф там зберігся б буквально
  if (c && c.secret) return isDate_(v) ? '' : String(v).slice(0, 49999);
  if (isDate_(v)) return isNaN(v.getTime()) ? '' : v;
  if (typeof v === 'number') return isFinite(v) ? v : '';
  if (typeof v === 'boolean') return v;
  if (typeof v !== 'string') v = String(v);
  if (c && c.base === 'num') {
    var n = LinesCore.util.toNum(v);
    if (n !== null) return n;
  }
  return textCell_(v);
}
/* рядок, який Sheets перетворив би (формула, число, дата, час, TRUE/FALSE, #N/A…) або почався б
   з апострофа, записуємо з провідним апострофом — у клітинці лишається буквальний текст */
function textCell_(s) {
  s = String(s);
  if (s.length > 49999) s = s.slice(0, 49999);
  if (!s) return '';
  if (/^\s*[=+\-@']/.test(s) || /^[\t\r\n]/.test(s) ||
      (/^[\s\d.,:\/+\-%()eE₴$€£]+$/.test(s) && /\d/.test(s)) ||
      /^\s*\d{4}-\d{1,2}-\d{1,2}/.test(s) ||
      /^\s*(true|false)\s*$/i.test(s) ||
      /^\s*#(N\/A|REF!|DIV\/0!|VALUE!|NAME\?|NUM!|NULL!|ERROR!)\s*$/i.test(s)) {
    return '\'' + s;
  }
  return s;
}
/* незмінна клітинка при перезаписі діапазону: текст знову захищаємо */
function keepCell_(v) { return typeof v === 'string' ? textCell_(v) : v; }
/* що поверне getValues після запису значення cellOut_ (для кешів) */
function readBack_(v) {
  if (isDate_(v)) return new Date(v.getTime());
  return typeof v === 'string' && v.charAt(0) === '\'' ? v.slice(1) : v;
}
/* … у стовпець c: порожня клітинка з прапорцем читається як FALSE */
function cellBack_(c, v) {
  if (c && c.secret) return v;
  var x = readBack_(v);
  return x === '' && c && c.base === 'bool' && !c.nullable ? false : x;
}

/* додати рядки в кінець аркуша (із запасом); успадковані прапорці (порожні = FALSE, що зсунуло б
   getLastRow) знімаємо, решта оформлення (формат дати, списки) лишається */
function growRows_(sh, need, h) {
  var max = sh.getMaxRows();
  if (max >= need) return;
  var add = Math.max(need - max, GROW_ROWS);
  try {
    sh.insertRowsAfter(max, add);
  } catch (e) {
    if (!isCellLimit_(e)) throw e;
    // запас не вміщається в ліміт клітинок — лише потрібні рядки
    add = need - max;
    try { sh.insertRowsAfter(max, add); } catch (e2) { if (isCellLimit_(e2)) throw fullError_(); throw e2; }
  }
  (h ? h.known : []).forEach(function (kc) {
    if (kc.c.base === 'bool' && !kc.c.nullable) sh.getRange(max + 1, kc.col, add, 1).clearDataValidations().clearContent();
  });
}
function growCols_(sh, need) {
  var max = sh.getMaxColumns();
  if (max < need) sh.insertColumnsAfter(max, need - max);
}
/* порожні стовпці праворуч від даних (нова вкладка — 26 стовпців) теж займають місце в ліміті клітинок */
function trimCols_(sh, h) {
  var keep = Math.max(1, h.width, sh.getLastColumn()), max = sh.getMaxColumns();
  if (max > keep) sh.deleteColumns(keep + 1, max - keep);
}
function isCellLimit_(e) { return /above the limit of [\d,.\s]+ cells/i.test(errText_(e)); }
function fullError_() {
  return LinesCore.util.AppError('SERVER_ERROR', 'Google-таблиця заповнена (ліміт — 10 млн клітинок), запис неможливий. ' +
    'Керівнику: меню таблиці «' + MENU_TITLE + ' → Архівувати старі чек-листи». Записи планшетів чекають у черзі.');
}
/* клітинок у сітці всіх аркушів (разом із порожніми) — саме їх рахує ліміт Google */
function gridCells_(ss) {
  var n = 0;
  ss.getSheets().forEach(function (sh) { n += sh.getMaxRows() * sh.getMaxColumns(); });
  return n;
}
function capacityNote_(cells) {
  if (cells < CELL_WARN) return '';
  return 'Google-таблиця заповнена на ' + Math.floor(cells / CELL_LIMIT * 100) + '% (' + fmtInt_(cells) + ' з ' + fmtInt_(CELL_LIMIT) +
    ' клітинок). Після досягнення ліміту записи з планшетів перестануть зберігатися. Перенесіть давні чек-листи ' +
    'в архів: меню таблиці «' + MENU_TITLE + ' → Архівувати старі чек-листи».';
}
function fmtInt_(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' '); }

/* =====================================================================
   Задачі за розкладом і пункти меню
   ===================================================================== */

/* виконати fn(store, app, pre) під блокуванням; before(store, app) → pre — те, що робиться до блокування
   (читання довідника персоналу) */
function withApp_(fn, before) {
  var store = new SheetStore();
  var app = LinesCore.createApp(store, gasEnv_());
  secretSync_(store, app);
  var pre = before ? before(store, app) : null;
  return store.lock(function () { return fn(store, app, pre); });
}
/* задача тригера: LOCKED — у журнал (щоденну задачу надолужить щогодинна), інші помилки — далі (лист від Google) */
function runJob_(name, fn, before) {
  try {
    var r = withApp_(fn, before);
    console.log(name + ': ' + JSON.stringify(LinesCore.wire(r)));
    return r;
  } catch (e) {
    var er = LinesCore.util.errorResponse(e);
    console.error(name + ': ' + er.message);
    if (er.error === 'LOCKED') return er;
    throw e;
  }
}

/* щодня о digest_hour: звіт керівництву + оновлення аркуша «План ППР» */
function dailyJob() {
  return runJob_('dailyJob', function (store, app) { return dailyWork_(store, app, new Date()); });
}
/* тіло щоденної задачі; успіх (або звіт не потрібен / немає отримувачів) позначається днем у LAST_DAILY
   (ключ 'digest:<день>' не дасть другого листа); невдале надсилання — ні, його повторить hourlyJob */
function dailyWork_(store, app, now) {
  var S = app.settings(), res = { ok: true, digest: 'none', plan: 0 };
  var d = app.buildDigest(now);
  var cells = gridCells_(store.ss), note = capacityNote_(cells);
  res.has_content = d.has_content;
  res.cells = cells;
  if (note) { res.warning = note; console.warn(note); }
  if (d.has_content || S.digest_mode === 'always' || note) {
    var r = deliver_(store, app, [{ key: 'digest:' + app.timeKit().key(now), kind: 'digest', to: d.to, subject: d.subject,
      html: note ? noteHtml_(d.html, note) : d.html, text: note ? 'УВАГА. ' + note + '\n\n' + d.text : d.text }])[0];
    res.digest = r.status;
    res.to = r.to;
    if (r.error) res.error = r.error;
  }
  res.plan = app.refreshPlan().count;
  // отримувачі є, а лист не пішов (ліміт Gmail, збій пошти) — день не позначаємо: щогодинна задача повторить
  // (той самий ключ 'digest:<день>' не дасть другого листа після успіху). Без отримувачів повтор марний.
  res.retry = res.digest === 'error' && !!(res.to && res.to.length);
  if (!res.retry) PropertiesService.getScriptProperties().setProperty('LAST_DAILY', app.timeKit().key(now));
  return res;
}
function digestHour_(S) { return Math.max(0, Math.min(23, Math.round(+S.digest_hour || 0))); }
/* сьогоднішній щоденний запуск пропущено (LOCKED, збій Sheets, тригер видалено чи створено вже після
   години звіту — напр. у день setup): година звіту настала, а LAST_DAILY — не сьогодні. Лише за
   сьогодні: звіт будується на «зараз» і має ключ 'digest:<сьогодні>' — надолуження вночі за вчора
   надіслало б сьогоднішній звіт завчасно й «з'їло» вчасний. Дублікат листа не дасть той самий ключ. */
function dailyMissed_(app, now) {
  var K = app.timeKit();
  if (K.parts(now).H < digestHour_(app.settings())) return false;
  return (PropertiesService.getScriptProperties().getProperty('LAST_DAILY') || '') < K.key(now);
}
/* попередження на початку листа (після <body>) */
function noteHtml_(html, note) {
  var box = '<div style="max-width:720px;margin:16px auto 0;padding:10px 14px;border:1px solid #d9a441;border-radius:8px;' +
    'background:#fff4dc;color:#5a3b00;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.45;"><b>Увага.</b> ' +
    escHtml_(note) + '</div>';
  var m = /<body[^>]*>/i.exec(html || '');
  return m ? html.slice(0, m.index + m[0].length) + box + html.slice(m.index + m[0].length) : box + (html || '');
}

/* щогодини: персонал із довідника (якщо підключено) → сповіщення про роботи, строк яких настав (кожен ключ — один
   раз); пропущений щоденний звіт */
function hourlyJob() {
  return runJob_('hourlyJob', function (store, app, staff) {
    var r = dueCheck_(store, app), now = new Date();
    if (staff) r.staff_sync = staff;
    if (!staff || !staff.ok) staffNoteSafe_(store, app);       // після вдалої синхронізації примітку вже оновлено
    try { syncTriggers_(app.settings(), false); } catch (e) { console.warn('Тригер звіту: ' + errText_(e)); }
    if (dailyMissed_(app, now)) {
      // збій звіту не зриває сповіщень про строки (вони вже надіслані); наступна година спробує знову
      try { r.daily = dailyWork_(store, app, now); } catch (e) { r.daily = { ok: false, error: errText_(e) }; console.error('Надолуження звіту: ' + errText_(e)); }
    }
    return r;
  }, hourlySync_);
}
/* щогодинне оновлення персоналу з довідника — до основної роботи задачі. Збій (немає доступу, аркуша, стовпця,
   зайняте блокування) не зупиняє перевірку строків: причина — в журналі (лише текст) і в staff_sync_note.
   У результат задачі й журнал — тільки числа (syncBrief_), без імен */
function hourlySync_(store, app) {
  if (!app.settings().staff_source) return null;
  try {
    return syncBrief_(syncStaff_(store, app));
  } catch (e) {
    var er = LinesCore.util.errorResponse(e);
    console.error('Персонал із довідника не оновлено: ' + er.message);
    return { ok: false, error: er.error, message: er.message };
  }
}
function dueCheck_(store, app) {
  var idx = noticeIndex_(store);
  var alerts = app.dueAlerts(new Date(), idx.sent);
  var out = alerts.length ? deliver_(store, app, alerts) : [];
  var due = app.dueAll().filter(function (d) { return d.status === 'due'; }).length;
  return { ok: true, due: due, alerts: alerts.length,
    sent: out.filter(function (x) { return x.status === 'sent'; }).length,
    failed: out.filter(function (x) { return x.status === 'error'; }).length,
    errors: out.filter(function (x) { return x.error; }).map(function (x) { return x.error; }) };
}

/* меню: Початкове налаштування */
function setup() {
  return menu_('Початкове налаштування', function () {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var store = new SheetStore(ss);
    var app = LinesCore.createApp(store, gasEnv_());           // gasEnv_ створює AUTH_SECRET, якщо його ще немає
    AUTH_FRESH_ = false;                                       // персонал нижче однаково оновлюється з довідника
    // довідник персоналу (якщо підключено) читаємо до блокування: чужа таблиця — повільно; запис — уже під ним
    var ref = null, refErr = '';
    if (app.settings().staff_source) {
      try { ref = readStaffRef_(app.settings()); } catch (e) { refErr = errText_(e); }
    }
    return store.lock(function () {
      var created = store.ensureSchema(true);
      var roles = upgradeStaff_(store);
      // налаштування: відсутні ключі з типовими значеннями; порожній опис — доповнюємо
      var have = {};
      store.all('settings').forEach(function (r) { var n = LinesCore.norm('settings', r); if (n.key && !have[n.key]) have[n.key] = n; });
      var add = app.settingsRows().filter(function (r) { return !have[r.key]; });
      var upd = [], url = ss.getUrl();
      LinesCore.SETTINGS_META.forEach(function (m) {
        if (!have[m.key]) return;
        var p = { key: m.key }, ch = false;
        if (!have[m.key].note) { p.note = m.note; ch = true; }
        if (m.key === 'sheet_url' && have[m.key].value !== url) { p.value = url; ch = true; }
        if (ch) upd.push(p);
      });
      if (!have.sheet_url) {
        var meta = LinesCore.SETTINGS_META.filter(function (m) { return m.key === 'sheet_url'; })[0];
        add.push({ key: 'sheet_url', value: url, note: meta ? meta.note : '' });
      }
      store.insert('settings', add);
      store.update('settings', upd);
      var S = app.settings();
      var tzNote = '';
      // пояс таблиці = пояс заводу; уже записані дати зберігають свій момент часу
      try { retimeZone_(store, S.tz); } catch (e) { tzNote = errText_(e); }
      var scriptTz = Session.getScriptTimeZone();
      // секрети — лише якщо їх ще немає
      var props = PropertiesService.getScriptProperties(), gen = [];
      if (!props.getProperty('API_TOKEN')) { props.setProperty('API_TOKEN', newToken_()); gen.push('токен доступу'); }
      if (!props.getProperty('ADMIN_PIN')) { props.setProperty('ADMIN_PIN', newPin_()); gen.push('PIN керівника'); }
      var trig = syncTriggers_(S, true);
      var removed = dropDefaultSheet_(ss, store);
      // персонал із довідника: щойно прочитане — в «Персонал»; не прочитано — причина в налаштуваннях і в підсумку
      var staff = null;
      if (S.staff_source) {
        if (ref && !refSame_(ref, refAddr_(S))) { ref = null; refErr = REF_MOVED_MSG; }
        if (ref) {
          try { staff = app.importStaff(ref); } catch (e) { refErr = errText_(e); }
        } else {
          try { app.staffSyncFailed(refErr); } catch (e) { console.warn('Причину не записано в налаштування: ' + errText_(e)); }
        }
      }
      staffNoteSafe_(store, app);
      var cells = gridCells_(ss), full = capacityNote_(cells);
      var steps = [];
      if (!apiUrl_(props)) {
        steps.push('Розгорнути → Нове розгортання → тип «Веб-застосунок» (виконувати від імені: «Я»; доступ: «Будь-хто») → ' +
          'скопіюйте URL, що закінчується на /exec, і вставте його в меню «' + MENU_TITLE + ' → Вказати адресу веб-застосунку (/exec)».');
      }
      if (!digestTo_(app).length) {
        steps.push('Аркуш «' + LinesCore.SCHEMA.settings.sheet + '» → параметр «manager_emails»: адреси керівників через кому ' +
          (S.staff_source ? '(або email у довіднику персоналу людям, чия роль чи посада є в «roles_notify»). '
            : '(або «Email» працівника з посадою «' + LinesCore.LABELS.role.manager + '» на аркуші «' + LinesCore.SCHEMA.staff.sheet + '»). ') +
          'Без них листи-нагадування не надсилаються керівництву. Перевірка — «' + MENU_TITLE + ' → Надіслати звіт зараз».');
      }
      steps.push('«' + MENU_TITLE + ' → Показати токен і PIN» — адреса й токен для планшетів.');
      if (!S.staff_source) {
        steps.push('Якщо людей, ролі та PIN веде окрема таблиця-довідник підприємства — «' + MENU_TITLE + ' → Підключити довідник персоналу».');
      }
      var msg = 'Готово. ' + (created.length ? 'Створено аркуші: ' + created.join(', ') + '.' : 'Усі аркуші вже були.') +
        '\nНалаштувань додано: ' + add.length + '.' +
        (roles ? '\nАркуш «' + LinesCore.SCHEMA.staff.sheet + '»: роль перенесено зі стовпця «' + staffTitle_('position') + '» у «' +
          staffTitle_('role') + '» — рядків: ' + roles + '.' : '') +
        (staff ? '\nПерсонал із довідника: активних — ' + staff.active + ', з PIN — ' + staff.with_pin + ', можуть працювати на лініях — ' +
          staff.can_use + ', можуть відкривати «Керівництво» — ' + staff.can_admin + (staff.issues_total ? ', зауважень — ' + staff.issues_total : '') + '.' : '') +
        (S.staff_source && !staff ? '\nУвага: персонал із довідника не оновлено. ' + refErr : '') +
        (gen.length ? '\nЗгенеровано: ' + gen.join(' і ') + '.' : '') +
        '\nТригери: щоденний звіт о ' + S.digest_hour + ':00 (' + S.tz + '), щогодинна перевірка строків ТО.' +
        (scriptTz && !sameTz_(scriptTz, S.tz) ? '\nУвага: пояс скрипту (' + scriptTz + ') відрізняється від поясу заводу (' + S.tz +
          '). Змініть timeZone в appsscript.json.' : '') +
        (pinOk_(props.getProperty('ADMIN_PIN')) ? '' : '\nУвага: ' + pinWarn_()) +
        (tzNote ? '\nПояс таблиці не змінено: ' + tzNote : '') +
        (full ? '\nУвага: ' + full : '') +
        '\n\nДалі:\n' + steps.map(function (s, i) { return (i + 1) + '. ' + s; }).join('\n');
      return { ok: true, message: msg, created: created, settings_added: add.length, generated: gen,
        triggers: trig, tz: S.tz, removed_sheet: removed, cells: cells, roles_copied: roles,
        staff_sync: staff ? syncBrief_(staff) : (S.staff_source ? { ok: false, message: refErr } : null) };
    });
  });
}
function staffTitle_(k) {
  var c = LinesCore.SCHEMA.staff.cols.filter(function (x) { return x.k === k; })[0];
  return c ? c.t : k;
}
/* Перехід із версії 1.1: там роль людини (Оператор, Керівник …) стояла в стовпці «Посада». Тепер «Посада» — довільний
   текст, а роль — окремий стовпець «Роль в обліку»: для рядків, де він порожній, а в «Посада» стоїть саме назва ролі,
   роль копіюється туди («Посада» лишається як була; люди, PIN і «Лінії» не змінюються). Старий випадний список ролей
   знімається зі стовпця «Посада» один раз — коли новий стовпець щойно дописано. → скільки рядків доповнено */
function upgradeStaff_(store) {
  var sh = store.sheet_('staff');
  if (!sh) return 0;
  var h = store.head_('staff');
  if (!h.map.id || !h.map.position || !h.map.role) return 0;
  if ((store.added_.staff || []).indexOf('role') >= 0 && sh.getMaxRows() > 1) {
    sh.getRange(2, h.map.position, sh.getMaxRows() - 1, 1).clearDataValidations();
  }
  var patches = [], seen = {};
  store.all('staff').forEach(function (r) {
    var id = keyStr_(r.id), label = roleLabel_(r.position);
    if (!id || has_(seen, id)) return;
    seen[id] = 1;
    if (label && str_(r.role) === '') patches.push({ id: id, role: label });
  });
  if (patches.length) store.update('staff', patches);
  return patches.length;
}
/* текст — саме назва ролі в обліку (або її код) → назва ролі; інакше '' */
function roleLabel_(text) {
  var s = str_(text).toLowerCase(), L = LinesCore.LABELS.role;
  if (!s) return '';
  for (var code in L) if (has_(L, code) && (String(L[code]).toLowerCase() === s || code === s)) return L[code];
  return '';
}

/* меню: Заповнити демо-даними (лише в порожню таблицю) */
function seedDemoData() {
  return menu_('Демо-дані', function () {
    var store = new SheetStore(), env = gasEnv_();
    if (AUTH_FRESH_) secretSync_(store, LinesCore.createApp(store, env));
    return store.lock(function () {
      if (store.all('lines').length) {
        return { ok: false, message: 'На аркуші «' + LinesCore.SCHEMA.lines.sheet + '» уже є дані. ' +
          'Демо-дані можна додати лише в порожню таблицю.' };
      }
      store.ensureSchema(false);
      var r = LinesCore.seedDemo(store, env, { now: new Date() });
      var app = LinesCore.createApp(store, env);
      var plan = app.refreshPlan().count;
      var c = r.counts || {};
      return { ok: true, counts: c, plan: plan, message: 'Демо-дані додано: ліній — ' + (c.lines || 0) + ', агрегатів — ' +
        (c.units || 0) + ', подій — ' + (c.events || 0) + ', чек-листів — ' + (c.checks || 0) + ', робіт — ' + (c.works || 0) +
        '. Рядків у «Плані ППР»: ' + plan + '.' };
    });
  });
}

/* меню: Надіслати звіт зараз (незалежно від digest_mode) */
function sendDigestNow() {
  return menu_('Щоденний звіт', function () {
    return withApp_(function (store, app) {
      var now = new Date(), d = app.buildDigest(now);
      if (!d.to.length) return { ok: false, message: 'Не задано отримувачів: заповніть ' + mailWhere_(app) + '.' };
      var r = deliver_(store, app, [{ key: 'digest:manual:' + now.getTime(), kind: 'digest', to: d.to,
        subject: d.subject, html: d.html, text: d.text }], { force: true })[0];
      return r.status === 'sent' ? { ok: true, to: r.to, message: 'Звіт надіслано: ' + r.to.join(', ') + '.' }
        : { ok: false, message: 'Звіт не надіслано. ' + r.error };
    });
  });
}

/* меню: Перевірити строки ТО зараз */
function checkDueNow() {
  return menu_('Строки ТО', function () {
    return withApp_(function (store, app) {
      var r = dueCheck_(store, app);
      r.message = 'Прострочених робіт: ' + r.due + '. Нових сповіщень надіслано: ' + r.sent + '.' +
        (r.errors.length ? '\nНе надіслано: ' + r.errors[0] : '');
      return r;
    });
  });
}

/* меню: Оновити «План ППР» */
function refreshPlan() {
  return menu_('План ППР', function () {
    return withApp_(function (store, app) {
      var r = app.refreshPlan();
      return { ok: true, count: r.count, message: 'Аркуш «' + LinesCore.SCHEMA.plan.sheet + '» оновлено: ' + r.count + ' рядк.' };
    });
  });
}

/* меню: Перерахувати мотогодини (стан ліній, лічильники, регламенти) */
function recomputeAll() {
  return menu_('Перерахунок', function () {
    return withApp_(function (store, app) {
      var r = app.recomputeAll();
      r.message = 'Перераховано: ліній — ' + r.lines + ', регламентів — ' + r.rules + ', лічильників — ' + r.meters + '.';
      return r;
    });
  });
}

/* меню: Показати токен і PIN. Адреса — лише …/exec: збережена власником (API_URL) або getUrl(), якщо
   він повернув саме …/exec. З меню getUrl() зазвичай дає …/dev (тестова адреса розгортання HEAD: лише
   для редакторів, анонімний планшет отримає сторінку входу Google замість JSON) — її не показуємо.
   Секрет підпису (AUTH_SECRET) тут не показується й нікуди не повертається. */
function showSecrets() {
  var p = PropertiesService.getScriptProperties();
  var token = p.getProperty('API_TOKEN') || '', pin = p.getProperty('ADMIN_PIN') || '', url = apiUrl_(p), svc = '';
  if (!url) { try { svc = String(ScriptApp.getService().getUrl() || ''); } catch (e) { svc = ''; } }
  var how = 'Розгорнути → Керування розгортаннями → ваш веб-застосунок → скопіюйте URL, що закінчується на /exec, ' +
    'і вставте його в меню «' + MENU_TITLE + ' → Вказати адресу веб-застосунку (/exec)».';
  var addr = url ? url
    : (/\/dev$/.test(svc) ? 'ще не вказано. Увага: адреса, що закінчується на /dev, — тестова, на планшетах вона НЕ працює. '
      : 'ще не вказано (якщо веб-застосунок не розгорнуто: Розгорнути → Нове розгортання → Веб-застосунок, від імені «Я», доступ «Будь-хто»). ') + how;
  var msg = !token ? 'Спершу виконайте «' + MENU_TITLE + ' → Початкове налаштування».'
    : 'Адреса API (URL веб-застосунку, …/exec):\n' + addr +
      '\n\nТокен доступу: ' + token + '\nPIN керівника: ' + pin +
      '\n\nНа планшеті: відкрийте застосунок → «Google-таблиця підприємства» → «Далі» → вставте «Адреса веб-застосунку (/exec)» ' +
      'і «Токен доступу» → «Перевірити зв’язок».' +
      '\n\nКерівники входять у розділ «Керівництво» особисто: обирають себе зі списку й вводять власний PIN (потрібна роль ' +
      'керівника). «PIN керівника», показаний тут, — аварійний ключ власника таблиці: ним відкривають «Керівництво», коли ' +
      'особистий вхід недоступний (ще немає людей із PIN, не працює довідник). Не передавайте токен і PIN стороннім.' +
      (pin && !pinOk_(pin) ? '\n\n' + pinWarn_() : '');
  say_('Токен і PIN', msg);
  return { ok: !!token, token: token, pin: pin, url: url, message: msg };
}
/* адреса API для планшетів: збережена власником або getUrl(), якщо це …/exec */
function apiUrl_(props) {
  var u = str_(props.getProperty('API_URL'));
  if (EXEC_URL_RE.test(u)) return u;
  try { u = str_(ScriptApp.getService().getUrl()); } catch (e) { u = ''; }
  return EXEC_URL_RE.test(u) ? u : '';
}

/* меню: Вказати адресу веб-застосунку (/exec) — один раз після розгортання */
function setApiUrl(url) {
  return menu_('Адреса веб-застосунку', function () {
    var ui = uiOrNull_(), given = url;
    if (given === undefined || given === null || typeof given === 'object') {
      if (!ui) return { ok: false, message: 'Запустіть з меню таблиці «' + MENU_TITLE + '».' };
      var r = ui.prompt('Адреса веб-застосунку', 'Вставте URL веб-застосунку, що закінчується на /exec\n' +
        '(Розгорнути → Керування розгортаннями → ваш веб-застосунок → URL):', ui.ButtonSet.OK_CANCEL);
      if (r.getSelectedButton() !== ui.Button.OK) return { ok: false, cancelled: true };
      given = r.getResponseText();
    }
    var u = str_(given).replace(/[?#].*$/, '');
    if (/\/dev$/.test(u)) {
      return { ok: false, message: 'Це тестова адреса (/dev) — вона працює лише для редакторів проєкту. Потрібна адреса, що закінчується на /exec: ' +
        'Розгорнути → Керування розгортаннями.' };
    }
    if (!EXEC_URL_RE.test(u)) {
      return { ok: false, message: 'Це не адреса веб-застосунку Apps Script. Очікується https://script.google.com/macros/s/…/exec' };
    }
    PropertiesService.getScriptProperties().setProperty('API_URL', u);
    return { ok: true, url: u, message: 'Адресу збережено: ' + u + '\nДалі — «' + MENU_TITLE + ' → Показати токен і PIN».' };
  });
}

/* меню: Підключити довідник персоналу. Запитує адресу довідника → читає його → зберігає адресу разом із людьми
   (saveWithRef_: якщо довідник не годиться — нічого не змінюється) → показує підсумок. З редактора / тесту —
   connectStaffRef('<посилання або ID>') */
function connectStaffRef(address) {
  return menu_('Довідник персоналу', function () {
    var ui = uiOrNull_(), given = address;
    if (given === undefined || given === null || typeof given === 'object') {
      if (!ui) return { ok: false, message: 'Запустіть з меню таблиці «' + MENU_TITLE + ' → Підключити довідник персоналу».' };
      var r = ui.prompt('Підключити довідник персоналу', 'Вставте посилання на Google-таблицю довідника персоналу (або її ID).\n\n' +
        'Обліковий запис, від імені якого працює скрипт, повинен мати право перегляду довідника. Після підключення ' +
        'людей, ролі та PIN веде довідник; на аркуші «' + LinesCore.SCHEMA.staff.sheet + '» редагують лише «Лінії».', ui.ButtonSet.OK_CANCEL);
      if (r.getSelectedButton() !== ui.Button.OK) return { ok: false, cancelled: true };
      given = r.getResponseText();
    }
    var adr = str_(given);
    if (!LinesCore.util.sheetId(adr)) {
      return { ok: false, message: 'Це не схоже на адресу Google-таблиці. Вставте посилання виду https://docs.google.com/spreadsheets/d/…/edit або ID таблиці.' };
    }
    var store = new SheetStore(), env = gasEnv_();
    var app = LinesCore.createApp(store, env);
    AUTH_FRESH_ = false;                                       // нижче — повна синхронізація
    if (!store.sheet_('settings')) return { ok: false, message: 'Спершу виконайте «' + MENU_TITLE + ' → Початкове налаштування».' };
    var S = app.settings();
    S.staff_source = adr;
    var ref, alertTo = app.recipients('digest');
    try { ref = readStaffRef_(S); } catch (e) { return { ok: false, error: 'BAD_REQUEST', message: 'Довідник не підключено. ' + errText_(e) }; }
    var res = store.lock(function () {
      var x = saveWithRef_(store, env, app, { staff_source: adr }, ref, { admin: true, device: 'меню таблиці' }, '');
      if (x && x.ok) {
        staffNoteSafe_(store, app);
        refAlert_(store, app, { mode: 'on', by: 'меню таблиці (власник або редактор таблиці)', also: alertTo, device: 'меню таблиці', sum: x.staff_sync });
      }
      return x;
    });
    if (!res || !res.ok) return { ok: false, error: res && res.error, message: 'Довідник не підключено. ' + ((res && res.message) || '') };
    return { ok: true, staff_sync: syncBrief_(res.staff_sync), message: 'Довідник персоналу підключено.\n' + syncText_(res.staff_sync) +
      '\n\nДалі персонал оновлюється сам щогодини; одразу — «' + MENU_TITLE + ' → Оновити персонал з довідника».',
      log: 'Довідник персоналу підключено. ' + res.staff_sync.note };
  });
}

/* меню: Ключ контролера — видати контролеру з аркуша «Контролери» новий ключ (попередній одразу перестає діяти).
   Ключ показується один раз у вікні; у таблицю потрапляє лише його хеш, у журнал виконання — нічого.
   З редактора / тесту — newDeviceKey('<ID контролера>') */
function newDeviceKey(deviceId) {
  return menu_('Ключ контролера', function () {
    var ui = uiOrNull_(), given = deviceId, sheet = LinesCore.SCHEMA.devices.sheet;
    if (given === undefined || given === null || typeof given === 'object') {
      if (!ui) return { ok: false, message: 'Запустіть з меню таблиці «' + MENU_TITLE + ' → Ключ контролера».' };
      var r = ui.prompt('Ключ контролера', 'Введіть ID контролера з аркуша «' + sheet + '» (напр. A5).\n\n' +
        'Буде створено новий ключ; попередній ключ цього контролера перестане діяти.', ui.ButtonSet.OK_CANCEL);
      if (r.getSelectedButton() !== ui.Button.OK) return { ok: false, cancelled: true };
      given = r.getResponseText();
    }
    var id = str_(given);
    if (!id) return { ok: false, message: 'Не вказано ID контролера.' };
    var store = new SheetStore(), app = LinesCore.createApp(store, gasEnv_());
    var res = store.lock(function () { return app.handle({ action: 'device_key', id: id }, { admin: true, device: 'меню таблиці' }); });
    if (!res || !res.ok) return { ok: false, error: res && res.error, message: 'Ключ не створено. ' + ((res && res.message) || '') };
    return { ok: true, id: res.id, key: res.key,
      message: 'Ключ контролера «' + res.id + '»:\n\n' + res.key + '\n\nЗапишіть його в налаштування контролера зараз: вдруге ключ не ' +
        'показується (у таблиці зберігається лише хеш). Якщо ключ загублено — створіть новий.',
      log: 'Контролеру «' + res.id + '» видано новий ключ' };
  });
}

/* меню: Оновити персонал з довідника (зараз, не чекаючи щогодинної задачі) */
function syncStaffNow() {
  return menu_('Персонал із довідника', function () {
    var store = new SheetStore();
    var app = LinesCore.createApp(store, gasEnv_());
    AUTH_FRESH_ = false;                                       // нижче — повна синхронізація
    if (!app.settings().staff_source) {
      return { ok: false, message: 'Довідник персоналу не підключено. Скористайтеся «' + MENU_TITLE + ' → Підключити довідник персоналу».' };
    }
    var sum;
    try { sum = syncStaff_(store, app); } catch (e) {
      var er = LinesCore.util.errorResponse(e);
      return { ok: false, error: er.error, message: 'Персонал не оновлено. ' + er.message };
    }
    return { ok: true, staff_sync: syncBrief_(sum), message: 'Персонал оновлено з довідника.\n' + syncText_(sum), log: sum.note };
  });
}

/* меню: Зняти паузи входу — обнулити лічильники невірних PIN: «довгі» паузи людей, загальні лічильники та аварійний
   PIN власника. Лічильники «людина + пристрій» і «пристрій» перелічити неможливо (у ключі — назва пристрою), але
   вони й так живуть не довше 10 хвилин */
function unlockLogins() {
  return menu_('Паузи входу', function () {
    var store = new SheetStore(), keys = ['fl_lg_all', 'fl_lg_long', 'fl_lk_n', 'fl_adm_all', 'fl_adm_long', 'fl_ref_n'], n = 0;
    if (store.sheet_('staff')) {
      store.all('staff').forEach(function (r) {
        var id = LinesCore.util.toStr(LinesCore.norm('staff', r).id);
        if (id) { keys.push(loginKeys_(id, '').staff); n++; }
      });
    }
    CacheService.getScriptCache().removeAll(keys);
    return { ok: true, staff: n, message: 'Паузи входу знято: PIN працівників і аварійний PIN власника знову перевіряються.\n\n' +
      'Пауза на окремому планшеті (після ' + LOGIN_FAILS_PER_DEVICE + ' невірних PIN поспіль) минає сама за ' +
      Math.round(ADMIN_WINDOW_SEC / 60) + ' хвилин.\n\nЯкщо PIN хтось підбирав — змініть токен доступу планшетів ' +
      '(властивість скрипту API_TOKEN) і PIN людей, яких це стосувалося.' };
  });
}

/* меню: Архівувати старі чек-листи. Чек-листи й відповіді, старші за N місяців, переносяться в нову
   таблицю «… — архів …» на Диску власника й видаляються з робочої (звільняє місце в ліміті 10 млн
   клітинок). Події, роботи й показники не архівуються: з них ядро перераховує мотогодини, лічильники
   й строки ТО. Кроками по ARCHIVE_CHUNK рядків, кожен — під коротким блокуванням: спершу копія,
   потім видалення (збій між ними дає хіба що повтор рядків в архіві, а не втрату). */
function archiveLogs(months) {
  return menu_('Архівування', function () {
    var ui = uiOrNull_(), m = months;
    if (m === undefined || m === null || typeof m === 'object') {
      // без вікна підтвердження (редактор, тригер) — лише з явною кількістю місяців: archiveLogs(12)
      if (!ui) return { ok: false, message: 'Запустіть з меню таблиці «' + MENU_TITLE + ' → Архівувати старі чек-листи».' };
      var r = ui.prompt('Архівувати старі чек-листи', 'Чек-листи й відповіді, старші за вказану кількість місяців (щонайменше ' +
        ARCHIVE_MIN_MONTHS + '), буде перенесено в окрему нову Google-таблицю на вашому Диску й видалено з цієї. ' +
        'Журнали стану, робіт і показників лишаються.\n\nСтарші за скільки місяців? (порожньо — ' + ARCHIVE_MONTHS + ')', ui.ButtonSet.OK_CANCEL);
      if (r.getSelectedButton() !== ui.Button.OK) return { ok: false, cancelled: true };
      m = str_(r.getResponseText()) || ARCHIVE_MONTHS;
    }
    m = Math.floor(Number(m));
    if (!isFinite(m) || m < ARCHIVE_MIN_MONTHS) {
      return { ok: false, message: 'Вкажіть ціле число місяців, не менше ' + ARCHIVE_MIN_MONTHS + '.' };
    }
    return archiveOld_(m);
  });
}
function archiveOld_(months) {
  var t0 = Date.now(), env = gasEnv_(), ss = SpreadsheetApp.getActiveSpreadsheet();
  var app0 = LinesCore.createApp(new SheetStore(ss), env), K = app0.timeKit(), tz = app0.settings().tz;
  secretSync_(app0.store, app0);
  var cutoff = K.start(monthsBack_(K.key(new Date()), months)), until = K.fmtD(cutoff);
  var dest = null, moved = {}, left = false;
  ARCHIVE_TABLES.forEach(function (t) {
    moved[t] = 0;
    while (!left) {
      if (Date.now() - t0 > ARCHIVE_BUDGET_MS) { left = true; break; }
      var store = new SheetStore(ss);
      var n = store.lock(function () {
        var sh = store.sheet_(t);
        if (!sh) return 0;
        var h = store.head_(t), tc = h.map.ts, last = store.lastRow_(t, sh);
        if (!tc || last < 2) return 0;
        // лише суцільний початок журналу, старший за межу (журнал дописується в кінець майже за часом)
        var n0 = Math.min(ARCHIVE_CHUNK, last - 1), ts = sh.getRange(2, tc, n0, 1).getValues(), k = 0;
        while (k < n0 && isDate_(ts[k][0]) && ts[k][0].getTime() < cutoff.getTime()) k++;
        if (!k) return 0;
        var w = sh.getLastColumn(), rng = sh.getRange(2, 1, k, w);
        var head = sh.getRange(1, 1, 1, w).getValues()[0], vals = rng.getValues();
        if (!dest) {
          dest = SpreadsheetApp.create(MAIL_NAME + ' — архів чек-листів до ' + until);
          try { dest.setSpreadsheetTimeZone(tz); } catch (e) { /* пояс за замовчуванням */ }
        }
        archiveAppend_(dest, sh.getName(), head, vals);
        SpreadsheetApp.flush();
        if (k + 1 < sh.getMaxRows()) sh.deleteRows(2, k);
        else {
          // під заголовком не лишилося б жодного рядка (нові успадкували б його оформлення) —
          // останній рядок лише очищаємо: формат дат і списки лишаються, прапорці — прибираємо
          if (k > 1) sh.deleteRows(2, k - 1);
          sh.getRange(2, 1, 1, sh.getMaxColumns()).clearContent();
          h.known.forEach(function (kc) {
            if (kc.c.base === 'bool' && !kc.c.nullable) sh.getRange(2, kc.col).clearDataValidations().clearContent();
          });
        }
        store.forget_(t);
        return k;
      });
      if (!n) break;
      moved[t] += n;
    }
  });
  if (dest) archiveFinish_(dest);
  var total = 0;
  for (var t in moved) if (has_(moved, t)) total += moved[t];
  var cells = gridCells_(ss);
  var msg = !total ? 'Немає чек-листів, старших за ' + until + '. Зайнято клітинок: ' + fmtInt_(cells) + ' з ' + fmtInt_(CELL_LIMIT) + '.'
    : 'Перенесено в архів (записи до ' + until + '): чек-листів — ' + moved.checks + ', відповідей — ' + moved.answers + '.' +
      '\nАрхів: «' + dest.getName() + '» — ' + dest.getUrl() +
      '\nЗайнято клітинок: ' + fmtInt_(cells) + ' з ' + fmtInt_(CELL_LIMIT) + '.' +
      (left ? '\nНе все встигнуто за один запуск — запустіть «Архівувати старі чек-листи» ще раз (буде створено ще одну таблицю-архів).' : '');
  return { ok: true, moved: moved, until: until, cells: cells, partial: left, url: dest ? dest.getUrl() : '', message: msg };
}
/* дописати рядки в аркуш таблиці-архіву (створюється з заголовком; сітка — точно під дані) */
function archiveAppend_(dest, name, head, vals) {
  var w = head.length, sh = dest.getSheetByName(name), start;
  if (!sh) {
    sh = dest.insertSheet(name);
    if (sh.getMaxColumns() > w) sh.deleteColumns(w + 1, sh.getMaxColumns() - w);
    else if (sh.getMaxColumns() < w) sh.insertColumnsAfter(sh.getMaxColumns(), w - sh.getMaxColumns());
    sh.getRange(1, 1, 1, w).setValues([head.map(keepCell_)]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  start = Math.max(2, sh.getLastRow() + 1);
  if (sh.getMaxRows() < start + vals.length - 1) sh.insertRowsAfter(sh.getMaxRows(), start + vals.length - 1 - sh.getMaxRows());
  // значення (не формули); текст — буквально, дати — у форматі журналу
  sh.getRange(start, 1, vals.length, w).setValues(vals.map(function (row) { return row.map(keepCell_); }));
  head.forEach(function (x, j) {
    if (vals.some(function (row) { return isDate_(row[j]); })) sh.getRange(start, j + 1, vals.length, 1).setNumberFormat('dd.MM.yyyy HH:mm');
  });
}
/* архів: без порожнього першого аркуша і зайвих рядків */
function archiveFinish_(dest) {
  dest.getSheets().forEach(function (sh) {
    if (dest.getSheets().length > 1 && sh.getLastRow() === 0 && sh.getLastColumn() === 0) { dest.deleteSheet(sh); return; }
    var last = Math.max(2, sh.getLastRow() + 1);
    if (sh.getMaxRows() > last) sh.deleteRows(last + 1, sh.getMaxRows() - last);
  });
}
/* 'YYYY-MM-DD' мінус m місяців (день — не більший за останній день місяця) */
function monthsBack_(key, m) {
  var y = +key.slice(0, 4), mo = +key.slice(5, 7) - m, d = +key.slice(8, 10);
  while (mo < 1) { mo += 12; y--; }
  var dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return y + '-' + (mo < 10 ? '0' : '') + mo + '-' + (Math.min(d, dim) < 10 ? '0' : '') + Math.min(d, dim);
}

/* меню в таблиці */
function onOpen(e) {
  try {
    SpreadsheetApp.getUi().createMenu(MENU_TITLE)
      .addItem('Початкове налаштування', 'setup')
      .addItem('Заповнити демо-даними', 'seedDemoData')
      .addSeparator()
      .addItem('Підключити довідник персоналу', 'connectStaffRef')
      .addItem('Оновити персонал з довідника', 'syncStaffNow')
      .addItem('Зняти паузи входу', 'unlockLogins')
      .addItem('Ключ контролера (датчики ліній)', 'newDeviceKey')
      .addSeparator()
      .addItem('Надіслати звіт зараз', 'sendDigestNow')
      .addItem('Перевірити строки ТО зараз', 'checkDueNow')
      .addItem('Оновити «План ППР»', 'refreshPlan')
      .addItem('Перерахувати мотогодини', 'recomputeAll')
      .addItem('Архівувати старі чек-листи', 'archiveLogs')
      .addSeparator()
      .addItem('Вказати адресу веб-застосунку (/exec)', 'setApiUrl')
      .addItem('Показати токен і PIN', 'showSecrets')
      .addToUi();
  } catch (err) {
    console.warn('Меню не створено: ' + errText_(err));
  }
}

/* ------------------------------ допоміжне для задач ------------------------------ */

/* тригери: один щоденний (dailyJob о digest_hour у поясі заводу) і один щогодинний (hourlyJob);
   force — видалити наявні для цих функцій і створити заново */
function syncTriggers_(S, force) {
  var props = PropertiesService.getScriptProperties();
  var hour = digestHour_(S);
  var want = hour + '@' + S.tz, daily = [], hourly = [], changed = [];
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var f = t.getHandlerFunction();
    if (f === 'dailyJob') daily.push(t);
    else if (f === 'hourlyJob') hourly.push(t);
  });
  if (force || daily.length !== 1 || props.getProperty('DAILY_TRIGGER') !== want) {
    daily.forEach(function (t) { ScriptApp.deleteTrigger(t); });
    var b = ScriptApp.newTrigger('dailyJob').timeBased().atHour(hour).everyDays(1);
    try { b = b.inTimezone(S.tz); } catch (e) { /* пояс скрипту */ }
    b.create();
    props.setProperty('DAILY_TRIGGER', want);
    changed.push('dailyJob');
  }
  if (force || hourly.length !== 1) {
    hourly.forEach(function (t) { ScriptApp.deleteTrigger(t); });
    ScriptApp.newTrigger('hourlyJob').timeBased().everyHours(1).create();
    changed.push('hourlyJob');
  }
  return { daily_hour: hour, tz: S.tz, changed: changed };
}

/* порожній типовий аркуш нової таблиці («Аркуш1» / «Sheet1») більше не потрібен */
function dropDefaultSheet_(ss, store) {
  var ours = {};
  LinesCore.TABLES.forEach(function (t) { ours[LinesCore.SCHEMA[t].sheet] = 1; });
  var removed = '';
  ss.getSheets().forEach(function (sh) {
    var n = sh.getName();
    if (removed || ours[n] || !/^(Sheet|Аркуш|Лист|Arkusz)\s?\d+$/i.test(n)) return;
    if (sh.getLastRow() === 0 && sh.getLastColumn() === 0 && ss.getSheets().length > 1) { ss.deleteSheet(sh); removed = n; }
  });
  return removed;
}

/* випадкові значення з Utilities.getUuid (крипто-випадкові UUID v4) */
function randomBytes_(n) {
  var out = [];
  while (out.length < n) {
    var hex = Utilities.getUuid().replace(/-/g, '');
    hex = hex.slice(0, 12) + hex.slice(13, 16) + hex.slice(17);      // без версії та варіанта
    for (var i = 0; i + 1 < hex.length && out.length < n; i += 2) out.push(parseInt(hex.substr(i, 2), 16));
  }
  return out;
}
function newToken_() {
  var abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789', s = '';
  while (s.length < 24) {
    randomBytes_(32).forEach(function (b) { if (s.length < 24 && b < 228) s += abc.charAt(b % 57); });
  }
  return s;
}
/* PIN керівника: вводиться на планшеті цифровою клавіатурою — лише 4–8 цифр */
function pinOk_(pin) { return /^\d{4,8}$/.test(str_(pin)); }
function pinWarn_() {
  return 'PIN керівника (властивість скрипту ADMIN_PIN) має складатися з 4–8 цифр — інакше на планшеті його не ввести. ' +
    'Змініть його: ⚙ Налаштування проєкту → Властивості скрипту → ADMIN_PIN (або видаліть властивість і знову виконайте ' +
    '«' + MENU_TITLE + ' → Початкове налаштування» — буде згенеровано новий).';
}
/* той самий часовий пояс (Europe/Kyiv і його давня назва Europe/Kiev — один пояс) */
function sameTz_(a, b) {
  var n = function (z) { z = str_(z); return z === 'Europe/Kiev' ? 'Europe/Kyiv' : z; };
  return n(a) === n(b);
}
function newPin_() {
  var s = '';
  while (s.length < 6) randomBytes_(8).forEach(function (b) { if (s.length < 6 && b < 250) s += String(b % 10); });
  return s;
}

/* пункт меню: результат → повідомлення (без UI — у журнал виконання) */
function menu_(title, fn) {
  var r;
  try {
    r = fn();
  } catch (e) {
    var er = LinesCore.util.errorResponse(e);
    r = { ok: false, error: er.error, message: er.error === 'LOCKED' ? er.message : 'Помилка: ' + errText_(e) };
  }
  // r.log — текст для журналу виконання, коли вікна немає (без імен людей із довідника)
  if (r && r.message) say_(title, r.message, r.log);
  if (r && has_(r, 'log')) delete r.log;
  return r;
}
function uiOrNull_() {
  try { return SpreadsheetApp.getUi(); } catch (e) { return null; }   // тригер / веб-застосунок: UI немає
}
function say_(title, text, logText) {
  var ui = uiOrNull_();
  if (ui) {
    try { ui.alert(title, text, ui.ButtonSet.OK); return; } catch (e2) { /* далі — у журнал */ }
  }
  console.log(title + ': ' + (logText || text));
}

/* ------------------------------ дрібні утиліти ------------------------------ */

function has_(o, k) { return o !== null && o !== undefined && Object.prototype.hasOwnProperty.call(o, k); }
function isDate_(v) { return Object.prototype.toString.call(v) === '[object Date]'; }
function str_(v) { return v === null || v === undefined ? '' : String(v).trim(); }
function keyStr_(v) { return isDate_(v) ? '' : str_(v); }
function copy_(o) { var r = {}; for (var k in o) if (has_(o, k)) r[k] = o[k]; return r; }
function headNorm_(s) { return String(s).toLowerCase().replace(/[ʼ’‘`']/g, '\'').replace(/\s+/g, ' ').trim(); }
function errText_(e) { return String((e && e.message) || e); }
function escHtml_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
