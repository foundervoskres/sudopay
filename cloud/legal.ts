import { FREE_DAYS, PLANS } from "./billing.js";
import type { Lang } from "./texts.js";

/** /terms and /privacy. Every sentence describes what the code does: change them together. */

type Part = [title: string, ...text: string[]];
interface Doc {
  /** For the footer. */
  link: string;
  title: string;
  parts: Part[];
}
export const LEGAL_PAGES = ["terms", "privacy"] as const;
export type LegalPage = (typeof LEGAL_PAGES)[number];

const month = Number(PLANS.month.usd);
const year = Number(PLANS.year.usd);

export const legal: Record<Lang, { updated: string } & Record<LegalPage, Doc>> = {
  en: {
    updated: "December 20, 2026. Questions: hello@sudopay.app",
    terms: {
      link: "Terms",
      title: "Terms",
      parts: [
        ["What this is", "SudoPay hosting is made and run by MOWAY (moway.dev). You get your own shop on our server: payment pages, an admin and an API to take USDT, BTC and LTC. These terms are about the hosting. The program itself is open, and on your own server only its MIT license applies."],
        [
          "Price",
          `Free until the first real payment, and for ${FREE_DAYS} days after it. Then $${month} a month or $${year} a year, paid in crypto. We take no percentage of your payments.`,
          "Nothing is charged by itself: we have no card of yours. We write to you before the paid time ends. If you don't pay, 7 days after it ends the shop is paused: it takes no new payments, but money already sent still reaches you and the history stays. Pay, and it works again.",
          "If the price changes, the time you have paid for stays yours.",
        ],
        [
          "Your money",
          "BTC and LTC go from the customer straight to your wallet. USDT first lands on your shop's receiving wallet on our server and is sent on to the address you gave right after the payment. We don't hold a balance for you and can't take back a transfer once it is made.",
          "Check the address you enter. Money sent to a wrong address or in a wrong network may be lost, and a blockchain has nobody to ask for it back.",
          "Refunds to your customers are between you and them: you send them from your own wallet.",
        ],
        ["What we answer for", "We watch the servers, make a backup every hour and fix what breaks. We can't promise that the service never stops. Payments sent while it was down are found when it is back. We are not liable for lost profit, for blockchains, exchanges and rates, or for a password or a wallet that somebody got from you."],
        ["What is not allowed", "Fraud, anything illegal where you or your customers are, people and companies under sanctions, attacks on the service. We close such shops. Taxes and the rules of your business are on you."],
        ["Leaving", "Stop using it whenever you like. Download your data in Settings → Backup: the same file opens on your own server. To have the shop deleted, write to us from the email you signed up with."],
        ["Changes", "If something important changes here, we write to the shops' emails beforehand."],
      ],
    },
    privacy: {
      link: "Privacy",
      title: "Privacy",
      parts: [
        ["About you", "Your email, the shop's address, its language, the dates of sign-up, of the first payment and of the paid time. We need them to open the shop, write to you and count the hosting. We send only letters about your shop, no ads."],
        ["In your shop", "Invoices, payments, the wallet addresses you entered, the settings, and what you put there yourself: order numbers, descriptions, customer ids. The password is kept as a hash. Your wallet's seed phrase is never asked for. The key of the shop's receiving wallet is on our server, or it could not send USDT on to you."],
        ["About your customers", "The payment page asks for no name, email or account. The shop keeps the transfer: the sender's address, the amount and the transaction, which the blockchain shows to everybody anyway."],
        ["Visitors", "No analytics, no ads, no third-party scripts. One cookie remembers the language, another keeps you logged in to the admin. IP addresses are held in memory for a while to stop password guessing and floods. We keep no log of visits."],
        [
          "Who else sees it",
          "Contabo: the server. Cloudflare: domain names and the encrypted backups. Resend: letters to you. Telegram: our own notices about new shops and hosting payments, with the shop's address and your email. Blockchain nodes and explorers see the addresses your shop watches.",
          "If you connect Telegram, webhooks, your own backup storage or the AML check in the settings, your shop sends data there too. We don't sell data or give it to anyone else, unless the law obliges us.",
        ],
        ["Who looks inside", "We open a shop's data only to fix a problem or when you ask."],
        ["How long", "While the shop exists. A shop that was never set up is deleted after 2 days. Encrypted backups are kept for about a month, and then deleted data is gone from them too."],
        ["Your rights", "Ask what we have about you, correct it or have it deleted: write to hello@sudopay.app from the email you signed up with."],
      ],
    },
  },
  ru: {
    updated: "20 декабря 2026. Вопросы: hello@sudopay.app",
    terms: {
      link: "Условия",
      title: "Условия",
      parts: [
        ["Что это", "Хостинг SudoPay делает и ведёт MOWAY (moway.dev). Вы получаете свой магазин на нашем сервере: страницы оплаты, админку и API для приёма USDT, BTC и LTC. Эти условия про хостинг. Сама программа открыта, и на вашем сервере действует только её лицензия MIT."],
        [
          "Цена",
          `Бесплатно до первого настоящего платежа и ещё ${FREE_DAYS} дней после него. Дальше $${month} в месяц или $${year} в год, криптовалютой. Процент с ваших платежей мы не берём.`,
          "Само ничего не списывается: вашей карты у нас нет. Мы напишем до конца оплаченного срока. Если не оплатить, через 7 дней после него магазин встанет на паузу: новые платежи не принимает, но уже отправленные деньги дойдут, и история останется. Оплатите, и он снова заработает.",
          "Если цена изменится, уже оплаченное время остаётся вашим.",
        ],
        [
          "Ваши деньги",
          "BTC и LTC идут от покупателя сразу на ваш кошелёк. USDT сначала приходит на приёмный кошелёк вашего магазина на нашем сервере и сразу после оплаты уходит на адрес, который вы указали. Баланса у нас нет, и вернуть уже сделанный перевод мы не можем.",
          "Проверяйте адрес, который вводите. Деньги, отправленные на чужой адрес или не в той сети, могут пропасть, и в блокчейне не у кого просить их назад.",
          "Возвраты покупателям — между вами и ними: вы отправляете их со своего кошелька.",
        ],
        ["За что мы отвечаем", "Мы следим за серверами, каждый час делаем копию и чиним, что сломалось. Обещать, что сервис никогда не остановится, мы не можем. Платежи, отправленные во время остановки, найдутся, когда он вернётся. Мы не отвечаем за упущенную прибыль, за блокчейны, биржи и курсы, а также за пароль или кошелёк, которые кто-то узнал у вас."],
        ["Что нельзя", "Мошенничество, всё незаконное у вас или у ваших покупателей, люди и компании под санкциями, атаки на сервис. Такие магазины мы закрываем. Налоги и правила вашего бизнеса — на вас."],
        ["Если уходите", "Перестать пользоваться можно когда угодно. Скачайте данные в Настройках → Бэкап: этот же файл открывается на вашем сервере. Чтобы удалить магазин, напишите нам с почты, на которую регистрировались."],
        ["Изменения", "Если здесь изменится что-то важное, заранее напишем на почту магазинов."],
      ],
    },
    privacy: {
      link: "Конфиденциальность",
      title: "Конфиденциальность",
      parts: [
        ["О вас", "Почта, адрес магазина, его язык, даты регистрации, первого платежа и оплаченного срока. Они нужны, чтобы открыть магазин, писать вам и считать хостинг. Пишем только о вашем магазине, без рекламы."],
        ["В вашем магазине", "Счета, платежи, адреса кошельков, которые вы ввели, настройки и то, что вы записали сами: номера заказов, описания, номера клиентов. Пароль хранится в виде хеша. Сид-фразу вашего кошелька мы не спрашиваем никогда. Ключ приёмного кошелька магазина лежит на нашем сервере, иначе он не смог бы переслать вам USDT."],
        ["О ваших покупателях", "Страница оплаты не спрашивает имя, почту и не просит регистрации. Магазин хранит сам перевод: адрес отправителя, сумму и транзакцию, которые блокчейн и так показывает всем."],
        ["О посетителях", "Без аналитики, рекламы и чужих скриптов. Одна cookie помнит язык, другая держит вас в админке. IP-адреса какое-то время лежат в памяти, чтобы остановить подбор пароля и спам. Журнала посещений мы не ведём."],
        [
          "Кто ещё это видит",
          "Contabo: сервер. Cloudflare: доменные имена и зашифрованные копии. Resend: письма вам. Telegram: наши собственные уведомления о новых магазинах и оплатах хостинга, с адресом магазина и вашей почтой. Узлы и обозреватели блокчейнов видят адреса, за которыми следит ваш магазин.",
          "Если вы подключите в настройках Telegram, вебхуки, своё хранилище копий или AML-проверку, ваш магазин будет отправлять данные и туда. Мы не продаём данные и никому больше их не отдаём, если к этому не обязывает закон.",
        ],
        ["Кто смотрит внутрь", "Мы открываем данные магазина, только чтобы починить поломку или когда вы просите."],
        ["Как долго", "Пока магазин существует. Магазин, который так и не настроили, удаляется через 2 дня. Зашифрованные копии хранятся около месяца, потом удалённое исчезает и из них."],
        ["Ваши права", "Узнать, что у нас о вас есть, исправить или удалить: напишите на hello@sudopay.app с почты, на которую регистрировались."],
      ],
    },
  },
  uk: {
    updated: "20 грудня 2026 р. Питання: hello@sudopay.app",
    terms: {
      link: "Умови",
      title: "Умови",
      parts: [
        ["Що це", "Хостинг SudoPay створює й обслуговує MOWAY (moway.dev). Ви отримуєте власний магазин на нашому сервері: сторінки оплати, адмінку та API для приймання USDT, BTC і LTC. Ці умови стосуються хостингу. Сама програма відкрита, і на вашому власному сервері діє лише її ліцензія MIT."],
        [
          "Ціна",
          `Безкоштовно до першого справжнього платежу і ще ${FREE_DAYS} днів після нього. Далі $${month} на місяць або $${year} на рік, оплата криптовалютою. Відсотка з ваших платежів ми не беремо.`,
          "Нічого не списується автоматично: вашої картки в нас немає. Ми пишемо вам до кінця оплаченого терміну. Якщо не оплатити, через 7 днів після його закінчення магазин буде призупинено: нових платежів він не прийматиме, але вже надіслані гроші все одно дійдуть до вас, а історія збережеться. Оплатіть, і він знову запрацює.",
          "Якщо ціна зміниться, уже оплачений час залишиться вашим.",
        ],
        [
          "Ваші гроші",
          "BTC і LTC ідуть від покупця одразу на ваш гаманець. USDT спершу надходить на приймальний гаманець вашого магазину на нашому сервері й одразу після платежу пересилається на адресу, яку ви вказали. Ми не тримаємо для вас баланс і не можемо повернути вже зроблений переказ.",
          "Перевіряйте адресу, яку вводите. Гроші, надіслані на неправильну адресу або не в ту мережу, можна втратити, а в блокчейні немає в кого просити їх назад.",
          "Повернення коштів вашим покупцям — справа між вами та ними: ви надсилаєте їх зі свого гаманця.",
        ],
        ["За що ми відповідаємо", "Ми стежимо за серверами, щогодини робимо резервну копію й лагодимо те, що зламалося. Ми не можемо обіцяти, що сервіс ніколи не зупиниться. Платежі, надіслані під час зупинки, знайдуться, коли він знову запрацює. Ми не відповідаємо за упущену вигоду, за блокчейни, біржі й курси, а також за пароль чи гаманець, які хтось отримав від вас."],
        ["Що заборонено", "Шахрайство, усе незаконне там, де перебуваєте ви або ваші покупці, люди й компанії під санкціями, атаки на сервіс. Такі магазини ми закриваємо. Податки й правила вашого бізнесу — на вас."],
        ["Якщо ви йдете", "Припинити користуватися можна будь-коли. Завантажте свої дані в Налаштуваннях → Бекап: той самий файл відкривається на вашому власному сервері. Щоб видалити магазин, напишіть нам із пошти, яку вказали під час реєстрації."],
        ["Зміни", "Якщо тут зміниться щось важливе, ми заздалегідь напишемо на пошту магазинів."],
      ],
    },
    privacy: {
      link: "Конфіденційність",
      title: "Конфіденційність",
      parts: [
        ["Про вас", "Ваша пошта, адреса магазину, його мова, дати реєстрації, першого платежу й оплаченого терміну. Вони потрібні, щоб відкрити магазин, писати вам і вести облік хостингу. Ми надсилаємо лише листи про ваш магазин, без реклами."],
        ["У вашому магазині", "Рахунки, платежі, адреси гаманців, які ви ввели, налаштування і те, що ви записали самі: номери замовлень, описи, ідентифікатори клієнтів. Пароль зберігається як хеш. Сид-фразу вашого гаманця ми ніколи не запитуємо. Ключ приймального гаманця магазину зберігається на нашому сервері, інакше він не зміг би пересилати вам USDT."],
        ["Про ваших покупців", "Сторінка оплати не запитує ні імені, ні пошти, ні облікового запису. Магазин зберігає сам переказ: адресу відправника, суму й транзакцію, які блокчейн і так показує всім."],
        ["Відвідувачі", "Без аналітики, реклами й сторонніх скриптів. Один файл cookie запам’ятовує мову, інший зберігає ваш вхід в адмінку. IP-адреси деякий час зберігаються в пам’яті, щоб зупиняти підбір пароля і флуд. Журналу відвідувань ми не ведемо."],
        [
          "Хто ще це бачить",
          "Contabo: сервер. Cloudflare: доменні імена й зашифровані резервні копії. Resend: листи вам. Telegram: наші власні сповіщення про нові магазини й оплати хостингу, з адресою магазину і вашою поштою. Вузли та оглядачі блокчейнів бачать адреси, за якими стежить ваш магазин.",
          "Якщо ви підключите в налаштуваннях Telegram, вебхуки, власне сховище резервних копій або AML-перевірку, ваш магазин надсилатиме дані й туди. Ми не продаємо дані й нікому більше їх не передаємо, якщо цього не вимагає закон.",
        ],
        ["Хто зазирає всередину", "Ми відкриваємо дані магазину лише для того, щоб виправити проблему, або коли ви про це просите."],
        ["Як довго", "Поки магазин існує. Магазин, який так і не налаштували, видаляється через 2 дні. Зашифровані резервні копії зберігаються близько місяця, а потім видалені дані зникають і з них."],
        ["Ваші права", "Запитати, які дані про вас у нас є, виправити їх або видалити: напишіть на hello@sudopay.app з пошти, яку вказали під час реєстрації."],
      ],
    },
  },
};

/** /contact: the way to a person, without an account. */
export const contact: Record<Lang, { title: string; intro: string; email: string; help: string; bugs: string }> = {
  en: {
    title: "Contact",
    intro: "Questions before you start, or help with SudoPay, its hosting and the plugins for WHMCS, WooCommerce and Paymenter: write to us. You don't need an account.",
    email: "Email",
    help: "If something doesn't work, tell us the version, what you did and what you saw. Never send a password, an API key or a seed phrase.",
    bugs: "Report a bug on GitHub",
  },
  ru: {
    title: "Контакты",
    intro: "Вопросы до начала работы и помощь с SudoPay, хостингом и плагинами для WHMCS, WooCommerce и Paymenter: напишите нам. Регистрироваться не нужно.",
    email: "Почта",
    help: "Если что-то не работает, напишите версию, что вы сделали и что увидели. Никогда не присылайте пароль, API-ключ или сид-фразу.",
    bugs: "Сообщить об ошибке на GitHub",
  },
  uk: {
    title: "Контакти",
    intro: "Питання перед початком роботи й допомога із SudoPay, хостингом і плагінами для WHMCS, WooCommerce та Paymenter: напишіть нам. Реєструватися не потрібно.",
    email: "Пошта",
    help: "Якщо щось не працює, напишіть версію, що ви зробили і що побачили. Ніколи не надсилайте пароль, API-ключ або сид-фразу.",
    bugs: "Повідомити про помилку на GitHub",
  },
};
