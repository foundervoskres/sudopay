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
    already: (login, reset) => ({ subject: "У вас уже есть магазин SudoPay", text: `Войти: ${login}\nЗабыли пароль: ${reset}` }),
    reset: (link) => ({ subject: "Новый пароль SudoPay", text: `Нажмите, чтобы получить новый пароль:\n${link}\n\nСсылка работает час. Если вы этого не просили, ничего не делайте: старый пароль останется.` }),
    remind: (pay, before) => ({ subject: `Оплатите SudoPay до ${day(before, "ru")}`, text: `Месяц заканчивается. Оплатить: ${pay}\n\nБез оплаты магазин встанет на паузу ${day(before, "ru")}: новые платежи приниматься не будут, но всё уже отправленное дойдёт.` }),
    paused: (pay) => ({ subject: "Магазин SudoPay на паузе", text: `Новые платежи не принимаются. Уже отправленные дойдут, история на месте.\n\nОплатите, и магазин сразу заработает: ${pay}` }),
    paid: (until, admin) => ({ subject: "SudoPay оплачен", text: `Оплачено до ${day(until, "ru")}. Спасибо!\n${admin}` }),
    stuck: (sum, wallet) => ({ subject: `${sum} ещё не дошли до вашего кошелька`, text: `Деньги на вашем приёмном кошельке, но переслать их дальше пока не удалось. Мы уже смотрим.\n\nЕсли это TRON, проверьте, есть ли TRX на комиссию: ${wallet}` }),
  },
  en: {
    signup: (link) => ({ subject: "Open your SudoPay shop", text: `Press to create the shop and set a password:\n${link}\n\nThe link works for a day. If you didn't sign up, do nothing.` }),
    already: (login, reset) => ({ subject: "You already have a SudoPay shop", text: `Log in: ${login}\nForgot the password: ${reset}` }),
    reset: (link) => ({ subject: "Your new SudoPay password", text: `Press to get a new password:\n${link}\n\nThe link works for an hour. If you didn't ask for it, do nothing: the old password stays.` }),
    remind: (pay, before) => ({ subject: `Pay for SudoPay by ${day(before, "en")}`, text: `Your month is ending. Pay: ${pay}\n\nWithout it the shop is paused on ${day(before, "en")}: it takes no new payments, but everything already sent will arrive.` }),
    paused: (pay) => ({ subject: "Your SudoPay shop is paused", text: `It takes no new payments. The ones already sent will arrive, and the history is still there.\n\nPay and the shop works again at once: ${pay}` }),
    paid: (until, admin) => ({ subject: "SudoPay is paid", text: `Paid until ${day(until, "en")}. Thank you!\n${admin}` }),
    stuck: (sum, wallet) => ({ subject: `${sum} has not reached your wallet yet`, text: `The money is in your receiving wallet, but it could not be sent on yet. We are looking into it.\n\nIf it is TRON, check that there is TRX for the fee: ${wallet}` }),
  },
};

export const pages = {
  ru: {
    title: "Принимайте крипту на свой кошелёк",
    sub: `Бесплатно, пока не придёт первый платёж, и ещё ${FREE_DAYS} дней после него. Дальше $29 в месяц.`,
    email: "Почта",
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
    resetDone: "Войдите с ним и сразу смените на свой. Больше мы его не покажем.",
    login: "Войти",
    payTitle: (name: string) => `Оплата магазина ${name}`,
    paidUntil: (d: number) => `Оплачено до ${day(d, "ru")}.`,
    freeNow: "Пока бесплатно: месяц начнётся с первого настоящего платежа.",
    month: "Месяц — $29",
    year: "Год — $290",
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
    resetDone: "Log in with it and change it to your own right away. We won't show it again.",
    login: "Log in",
    payTitle: (name: string) => `Pay for ${name}`,
    paidUntil: (d: number) => `Paid until ${day(d, "en")}.`,
    freeNow: "Free for now: the month starts with the first real payment.",
    month: "Month — $29",
    year: "Year — $290",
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
