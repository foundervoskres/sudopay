import { adminDicts, type ADict, type Lang } from "./i18n";

/**
 * What a shop hosted by someone else says instead of the usual words. Only texts that would be
 * false there: the owner has no server to log in to, and the hosting pays the BNB and keeps the copies.
 * Everything else comes from i18n.ts, so there is one admin and not two.
 */
type Part<T> = { [K in keyof T]?: T[K] extends (...a: never[]) => unknown ? T[K] : T[K] extends object ? Part<T[K]> : T[K] };

const own: Record<Lang, Part<ADict>> = {
  ru: {
    sweepStatus: { gas: "Готовится" },
    err: {
      invalid_setup_code: "Неверный код. Откройте ссылку из нашего письма ещё раз.",
      internal_error: "Ошибка на нашей стороне. Попробуйте через пару минут.",
    },
    ov: { emptyText: "Создайте тестовый счёт и посмотрите чекаут глазами клиента. Первый настоящий тест — $1 в сети BSC. С него начнётся бесплатный месяц." },
    ck: { paymentSub: "создайте счёт на $1 и оплатите сами: проверите весь путь. С него начнётся бесплатный месяц" },
    topups: { feeNote: "Комиссия сети TRON вычитается из зачисления. В остальных сетях её нет." },
    card: { shopPays: "нет" },
    wallet: {
      catfeeIp: "CatFee попросит IP сервера: напишите на hello@sudopay.app, пришлём.",
      jStatus: { gas: "готовится" },
      jGasNote: "«Готовится»: перевод уйдёт сам. В TRON для этого нужен запас TRX.",
      withdrawConfirm: "Сервер отправит всё, что осталось на его адресах, на ваши адреса.",
    },
    rules: {
      clientPaysSub: "Только для TRON: «$149.00 + $2.00 за сеть», вам зачисляется цена товара. В BNB Chain комиссию платим мы.",
      feeHint: "«Своя цена» — в TRX, курс применится сам. Пусто — берём среднюю цену ваших сборов. «Не собирать меньше» — защита от пыли, по умолчанию минимум сети.",
    },
    tg: { gas: "Заканчивается TRX", gasText: "Только для TRON. Раз в сутки, пока не пополните." },
    access: { how: "Один владелец: пароль и, по желанию, 2FA." },
    backup: {
      fileText: "В нём всё: счета, клиенты, настройки и ключ к приёмным адресам. Храните его у себя.",
      forgotText: "Забыли пароль? Сбросьте его по ссылке из письма и скачайте новый файл.",
      dailyText: "Бот раз в день без звука присылает этот же файл.",
    },
    setup: {
      codeText: "Он в ссылке из нашего письма: откройте её ещё раз, и код подставится сам.",
      ownerText: "С этим логином и паролем вы будете входить в магазин. Пароль мы не знаем.",
      whereMoneyText: "Вставьте адрес своего кошелька. Для BTC и LTC нужен публичный ключ: если его нет, выключите их, включить можно позже. Секретную фразу SudoPay не спрашивает.",
    },
  },
  en: {
    sweepStatus: { gas: "Preparing" },
    err: {
      invalid_setup_code: "Wrong code. Open the link from our email again.",
      internal_error: "An error on our side. Try again in a couple of minutes.",
    },
    ov: { emptyText: "Create a test invoice and see the checkout as a customer. First real test: $1 on BSC. It starts your free month." },
    ck: { paymentSub: "create a $1 invoice and pay it yourself to check the whole way. It starts your free month" },
    topups: { feeNote: "The TRON network fee is taken from the credited amount. The other networks have none." },
    card: { shopPays: "none" },
    wallet: {
      catfeeIp: "CatFee asks for the server's IP: write to hello@sudopay.app and we'll send it.",
      jStatus: { gas: "preparing" },
      jGasNote: "“Preparing”: the transfer goes by itself. On TRON it needs some TRX.",
      withdrawConfirm: "The server sends everything left on its addresses to yours.",
    },
    rules: {
      clientPaysSub: "TRON only: “$149.00 + $2.00 network”, you get the item price. On BNB Chain we pay the fee.",
      feeHint: "“Own cost” is in TRX; the rate applies by itself. Empty — the average cost of your collections. “Don't collect below” protects from dust; default is the network minimum.",
    },
    tg: { gas: "TRX is running out", gasText: "TRON only. Once a day until you top up." },
    access: { how: "One owner: a password and, optionally, 2FA." },
    backup: {
      fileText: "Everything is in it: invoices, customers, settings and the key to the receiving addresses. Keep it somewhere safe.",
      forgotText: "Forgot the password? Reset it by the link we email you and download a new file.",
      dailyText: "Once a day the bot sends this same file, without a sound.",
    },
    setup: {
      codeText: "It is in the link from our email: open it again and the code fills in by itself.",
      ownerText: "You will log in to your shop with this username and password. We don't know the password.",
      whereMoneyText: "Paste your wallet's address. BTC and LTC need a public key: if you don't have one, turn them off, you can turn them on later. SudoPay never asks for the secret phrase.",
    },
  },
};

const over = <T extends object>(base: T, part: Part<T>): T =>
  Object.fromEntries(
    Object.entries(base).map(([k, v]) => {
      const p = part[k as keyof T];
      return [k, p === undefined ? v : typeof v === "object" ? over(v as object, p as object) : p];
    }),
  ) as T;

export const hostedDicts: Record<Lang, ADict> = { ru: over(adminDicts.ru, own.ru), en: over(adminDicts.en, own.en) };
