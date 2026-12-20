import { FREE_DAYS } from "./billing.js";
import type { Mail } from "./mail.js";

export type Lang = "ru" | "en";

const day = (ms: number, l: Lang) => new Date(ms).toLocaleDateString(l, { day: "numeric", month: "long", timeZone: "UTC" });

export const letters: Record<
  Lang,
  {
    signup: (link: string) => Mail;
    already: (login: string, reset: string) => Mail;
    reset: (link: string) => Mail;
    remind: (pay: string, before: number) => Mail;
    paused: (pay: string) => Mail;
    paid: (until: number, admin: string) => Mail;
    stuck: (sum: string, wallet: string) => Mail;
  }
> = {
  ru: {
    signup: (link) => ({ subject: "Откройте ваш магазин SudoPay", text: `Нажмите, чтобы создать магазин и задать пароль:\n${link}\n\nСсылка работает сутки. Если вы не регистрировались, ничего не делайте.` }),
    already: (login, reset) => ({ subject: "У вас уже есть магазин SudoPay", text: `Войти: ${login}\nЛогин вы придумали при настройке, обычно это owner, а не почта.\n\nЗабыли логин или пароль: ${reset}` }),
    reset: (link) => ({ subject: "Новый пароль SudoPay", text: `Нажмите, чтобы получить новый пароль:\n${link}\n\nСсылка работает час. Если вы этого не просили, ничего не делайте: старый пароль останется.` }),
    remind: (pay, before) => ({ subject: `Оплатите SudoPay до ${day(before, "ru")}`, text: `Срок заканчивается. Оплатить: ${pay}\n\nБез оплаты магазин встанет на паузу ${day(before, "ru")}: новые платежи приниматься не будут, но всё уже отправленное дойдёт.` }),
    paused: (pay) => ({ subject: "Магазин SudoPay на паузе", text: `Новые платежи не принимаются. Уже отправленные дойдут, история на месте.\n\nОплатите, и магазин сразу заработает: ${pay}` }),
    paid: (until, admin) => ({ subject: "SudoPay оплачен", text: `Оплачено до ${day(until, "ru")}. Спасибо!\n${admin}` }),
    stuck: (sum, wallet) => ({ subject: `${sum} ещё не дошли до вашего кошелька`, text: `Деньги на вашем приёмном кошельке, но переслать их дальше пока не удалось. Мы уже смотрим.\n\nЕсли это TRON, проверьте, есть ли TRX на комиссию: ${wallet}` }),
  },
  en: {
    signup: (link) => ({ subject: "Open your SudoPay shop", text: `Press to create the shop and set a password:\n${link}\n\nThe link works for a day. If you didn't sign up, do nothing.` }),
    already: (login, reset) => ({ subject: "You already have a SudoPay shop", text: `Log in: ${login}\nThe username is the one from the setup, usually owner, not your email.\n\nForgot the username or the password: ${reset}` }),
    reset: (link) => ({ subject: "Your new SudoPay password", text: `Press to get a new password:\n${link}\n\nThe link works for an hour. If you didn't ask for it, do nothing: the old password stays.` }),
    remind: (pay, before) => ({ subject: `Pay for SudoPay by ${day(before, "en")}`, text: `Your current period is ending. Pay: ${pay}\n\nWithout it the shop is paused on ${day(before, "en")}: it takes no new payments, but everything already sent will arrive.` }),
    paused: (pay) => ({ subject: "Your SudoPay shop is paused", text: `It takes no new payments. The ones already sent will arrive, and the history is still there.\n\nPay and the shop works again at once: ${pay}` }),
    paid: (until, admin) => ({ subject: "SudoPay is paid", text: `Paid until ${day(until, "en")}. Thank you!\n${admin}` }),
    stuck: (sum, wallet) => ({ subject: `${sum} has not reached your wallet yet`, text: `The money is in your receiving wallet, but it could not be sent on yet. We are looking into it.\n\nIf it is TRON, check that there is TRX for the fee: ${wallet}` }),
  },
};

type Item = readonly [title: string, text: string];
const items = (...list: Item[]) => list;

export const pages = {
  ru: {
    title: "Принимайте крипту на свой кошелёк",
    sub: `Бесплатно, пока не придёт первый платёж, и ещё ${FREE_DAYS} дней после него. Дальше $29 в месяц.`,
    email: "Почта",
    madeBy: "Сделано в",
    front: {
      tab: "SudoPay: приём криптоплатежей без комиссии",
      about: "SudoPay — криптовалютный платёжный шлюз. Принимайте USDT, BTC и LTC сразу на свой кошелёк, 0% с платежей. Открытый код, есть живое демо.",
      sub: "SudoPay принимает USDT, BTC и LTC за ваш товар или услугу. С платежей мы ничего не берём, вы платите только за хостинг.",
      demoTitle: "Сначала посмотрите",
      demoText: "Живое демо с тестовыми монетами. Регистрация и пароль не нужны.",
      toPay: "К оплате",
      received: "Получено за 30 дней",
      payTitle: "Как покупатель",
      payText: "Выберите монету, отсканируйте QR и увидите, как счёт станет оплаченным.",
      payGo: "Оплатить счёт",
      ownTitle: "Как владелец",
      ownText: "Счета, платежи, кошелёк и настройки магазина. Нажимайте смело.",
      ownGo: "Открыть админку",
      stepsTitle: "Магазин за три шага",
      steps: items(
        ["Почта и адрес", "Пришлём ссылку. По ней откроется ваш магазин, ставить ничего не нужно."],
        ["Ваш кошелёк", "Вставьте адрес своего кошелька. Если его нет, создадим прямо в браузере."],
        ["Первый счёт", "Отправьте покупателю ссылку на оплату или подключите сайт по API."],
      ),
      factsTitle: "Куда идут деньги",
      facts: items(
        ["На ваш кошелёк", "BTC и LTC приходят туда сразу. USDT проходит через приёмный кошелёк на сервере и уходит вам сразу после платежа."],
        ["Без процентов", "Комиссию сети BNB Chain платим мы. В TRON её доплачивает покупатель, а запас TRX пополняете вы."],
        ["Код открыт", "Лицензия MIT. Любой может прочитать, что программа делает с деньгами."],
      ),
      selfTitle: "Есть свой сервер?",
      selfText: "Поставьте SudoPay себе одной командой. Это бесплатно и навсегда.",
      selfGo: "Как поставить",
    },
    name: "Адрес магазина",
    nameHint: "Латинские буквы, цифры и дефис, от 3 до 30 знаков.",
    start: "Попробовать бесплатно",
    sentTitle: "Проверьте почту",
    sent: "Мы отправили письмо со ссылкой. Нет письма — посмотрите в спаме.",
    openTitle: "Создать магазин",
    open: "Создать и задать пароль",
    openNote: "Займёт до полминуты.",
    resetTitle: "Новый пароль",
    resetText: "Пришлём ссылку на почту, с которой вы регистрировались.",
    resetSend: "Прислать ссылку",
    resetGo: "Получить новый пароль",
    username: "Логин",
    lost2fa: "Нет телефона с кодами 2FA? Напишите на hello@sudopay.app с этой же почты.",
    resetDone: "Войдите с ним и сразу смените на свой. Больше мы его не покажем.",
    login: "Войти",
    payTitle: (name: string) => `Оплата магазина ${name}`,
    paidUntil: (d: number) => `Оплачено до ${day(d, "ru")}.`,
    freeUntil: (d: number) => `Бесплатно до ${day(d, "ru")}.`,
    pauseFrom: (d: number) => `Без оплаты магазин встанет на паузу ${day(d, "ru")}.`,
    freeNow: "Пока бесплатно: месяц начнётся с первого настоящего платежа.",
    month: "Месяц — $29",
    year: "Год — $290",
    payJoke: "Да, SudoPay оплачивают через SudoPay :) Откроется такая же страница, как у ваших клиентов, только платите вы нам, за хостинг.",
    order: (shop: string, plan: "month" | "year") => `Хостинг SudoPay на ${plan === "year" ? "год" : "месяц"}, магазин ${shop}`,
    payNote: "Оплата криптовалютой. Магазин продлится сам, как только платёж подтвердится.",
    err: {
      email: "Проверьте почту: похоже, в ней опечатка.",
      name: "Такой адрес не подойдёт: латинские буквы, цифры и дефис, от 3 до 30 знаков.",
      taken: "Этот адрес уже занят, выберите другой.",
      link: "Ссылка устарела. Запросите новую.",
      full: "Сейчас мест нет. Попробуйте через несколько дней.",
      many: "Слишком много попыток. Попробуйте через 15 минут.",
      shop: "Такого магазина нет.",
      broken: "Не получилось. Мы уже знаем об этом, попробуйте через несколько минут.",
    },
  },
  en: {
    title: "Take crypto straight to your wallet",
    sub: `Free until the first payment comes, and for ${FREE_DAYS} days after it. Then $29 a month.`,
    email: "Email",
    madeBy: "Made by",
    front: {
      tab: "SudoPay: crypto payment gateway, 0% fee",
      about: "SudoPay is a crypto payment gateway. Take USDT, BTC and LTC straight to your wallet, 0% of your payments. Open source, with a live demo.",
      sub: "SudoPay takes USDT, BTC and LTC for what you sell. We take nothing from your payments: you pay only for the hosting.",
      demoTitle: "Look at it first",
      demoText: "A live demo with test coins. No sign-up, no password.",
      toPay: "To pay",
      received: "Received in 30 days",
      payTitle: "As the customer",
      payText: "Pick a coin, scan the QR and watch the invoice turn paid.",
      payGo: "Pay an invoice",
      ownTitle: "As the owner",
      ownText: "Invoices, payments, the wallet and the shop's settings. Press anything.",
      ownGo: "Open the admin",
      stepsTitle: "Your shop in three steps",
      steps: items(
        ["Email and address", "We send you a link. It opens your shop, there is nothing to install."],
        ["Your wallet", "Paste your wallet's address. Don't have one? Make it right in the browser."],
        ["First invoice", "Send the customer a payment link, or connect your site over the API."],
      ),
      factsTitle: "Where the money goes",
      facts: items(
        ["To your wallet", "BTC and LTC land there at once. USDT passes through a receiving wallet on the server and is sent on to you right after the payment."],
        ["No percentage", "We pay the network fee on BNB Chain. On TRON the customer covers it, and you keep some TRX topped up."],
        ["The code is open", "MIT license. Anyone can read what the program does with the money."],
      ),
      selfTitle: "Have a server of your own?",
      selfText: "Install SudoPay there with one command. It's free, for good.",
      selfGo: "How to install",
    },
    name: "Shop address",
    nameHint: "Latin letters, digits and hyphens, 3 to 30 characters.",
    start: "Try it free",
    sentTitle: "Check your email",
    sent: "We sent you a letter with a link. Nothing there? Look in spam.",
    openTitle: "Create the shop",
    open: "Create and set a password",
    openNote: "It takes up to half a minute.",
    resetTitle: "New password",
    resetText: "We will send a link to the email you signed up with.",
    resetSend: "Send the link",
    resetGo: "Get a new password",
    username: "Username",
    lost2fa: "Lost the phone with the 2FA codes? Write to hello@sudopay.app from this same email.",
    resetDone: "Log in with it and change it to your own right away. We won't show it again.",
    login: "Log in",
    payTitle: (name: string) => `Pay for ${name}`,
    paidUntil: (d: number) => `Paid until ${day(d, "en")}.`,
    freeUntil: (d: number) => `Free until ${day(d, "en")}.`,
    pauseFrom: (d: number) => `Without a payment the shop is paused on ${day(d, "en")}.`,
    freeNow: "Free for now: the month starts with the first real payment.",
    month: "Month — $29",
    year: "Year — $290",
    payJoke: "Yes, you pay for SudoPay with SudoPay :) The next page is like the one your customers see, only this time you are paying us, for the hosting.",
    order: (shop: string, plan: "month" | "year") => `SudoPay hosting for a ${plan}, shop ${shop}`,
    payNote: "Paid in crypto. The shop is extended by itself once the payment is confirmed.",
    err: {
      email: "Check the email: there seems to be a typo.",
      name: "This address won't do: Latin letters, digits and hyphens, 3 to 30 characters.",
      taken: "This address is taken, pick another one.",
      link: "The link is out of date. Ask for a new one.",
      full: "No places right now. Try again in a few days.",
      many: "Too many attempts. Try again in 15 minutes.",
      shop: "There is no such shop.",
      broken: "It didn't work. We already know, try again in a few minutes.",
    },
  },
};
export type PageError = keyof (typeof pages)["en"]["err"];
