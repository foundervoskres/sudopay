// Checkout copy, Russian and English.

export type Lang = "en" | "ru";

const KEY = "sudopay:lang";
const ours = (v: string | null | undefined): Lang | null => (v === "ru" || v === "en" ? v : null);

/** The visitor chose a language: the next pages open in it. */
export function saveLang(l: Lang): void {
  try {
    localStorage.setItem(KEY, l);
  } catch {
    /* private mode */
  }
}

/** The visitor's language: from the link they came by (?lang=ru), chosen earlier, or the first of ours in the browser's list. */
export function browserLang(): Lang {
  const url = new URL(window.location.href);
  const linked = ours(url.searchParams.get("lang"));
  if (linked) {
    saveLang(linked);
    // Out of the address: after a switch on the page a reload must not bring the link's language back.
    url.searchParams.delete("lang");
    window.history.replaceState(window.history.state, "", url);
    return linked;
  }
  try {
    const saved = ours(localStorage.getItem(KEY));
    if (saved) return saved;
  } catch {
    /* private mode */
  }
  for (const l of navigator.languages) {
    const known = ours(l.slice(0, 2).toLowerCase());
    if (known) return known;
  }
  return "en";
}

const ru = {
  order: (n: string) => `Заказ #${n}`,
  noNetwork: "Сеть не выбрана",
  change: "сменить",
  changeNetwork: "Сменить сеть",

  toPay: "К оплате",
  mustArrive: "Должно прийти ровно",
  topUp: "Доплатите",
  received: "Получено",
  paid: "Оплачено",
  invoice: "Счёт",
  arrived: "Пришло",

  feeDepends: "+ за сеть — зависит от монеты",
  networkFee: (fee: string) => `${fee} за сеть`,

  subUnder: (a: string, b: string) => `Уже пришло ${a} из ${b}`,
  subConfirm: "Пришло полностью, ждём сеть",
  subPaid: "Пришло полностью",
  subExpired: (when: string) => `Не оплачен · истёк ${when}`,
  subUnderFinal: (b: string) => `из ${b} · срок оплаты вышел`,
  subReview: "Пришло полностью, идёт проверка",
  subCancelled: "Счёт отменён",
  subRefunded: "Платёж возвращён",

  /** Starts the title of the browser tab: short, the status first. */
  tab: {
    loading: "Оплата",
    net: "Выберите сеть",
    pay: "Ждём перевод",
    under: "Ждём доплату",
    confirm: "Ждём подтверждения",
    review: "Платёж проверяется",
    paid: "Оплачено",
    paidLate: "Оплачено с опозданием",
    expired: "Счёт истёк",
    underFinal: "Пришло не всё",
    cancelled: "Счёт отменён",
    refunded: "Платёж возвращён",
  },

  stepPick: "Выберите сеть",
  stepNet: "Сеть",
  stepTransfer: "Перевод",
  stepWait: "Ждём перевод",
  stepWaitTopUp: "Ждём доплату",
  stepConfirm: "Подтверждения",
  stepDone: "Готово",
  stepPaid: "Оплачено",
  stepPaidLate: "Оплачено с опозданием",
  stepExpired: "Счёт истёк",
  stepUnderFinal: "Пришло не всё",
  stepReview: "Проверка",
  stepCancelled: "Счёт отменён",
  stepRefunded: "Возврат",
  left: (t: string) => `осталось ${t}`,

  pickTitle: "Чем будете платить?",
  walletFee: "Кошелёк или биржа возьмёт свою комиссию",
  pickNet: (name: string) => `сеть ${name}`,
  rateLocked: "Курс BTC и LTC зафиксирован до конца таймера.",
  direct: "Перевод идёт напрямую магазину — SudoPay не хранит деньги.",
  pickFailed: "Не удалось выбрать сеть. Попробуйте ещё раз или выберите другую.",
  rateUnavailable: "Курс сейчас недоступен. Попробуйте через минуту или выберите другую сеть.",

  shopAddress: "Адрес магазина",
  only: (what: string) => `Только ${what}`,
  checkEnds: "Сверьте начало и конец:",
  wrongNetwork: "Другая сеть или монета — перевод потеряется.",
  wrongNetworkShort: "Другая сеть или монета — перевод потеряется",
  fromExchange: "Платите с биржи?",
  fromExchangeText: "Она вычтет свою комиссию — введите сумму с её учётом.",
  sendInTime: "Отправьте до конца таймера. Биржа задержала вывод? Ничего, мы дождёмся.",
  noQrReader: "Биржа не читает QR? Скопируйте адрес.",
  cantTopUp: "Не получается доплатить?",
  writeShop: (order: string) => `Напишите магазину · заказ #${order}`,
  scanOrCopy: "Отсканируйте QR в кошельке или скопируйте адрес и сумму",
  qrOnlyAddress: "В QR только адрес — сумму введите вручную",
  qrTitle: "QR с адресом",
  qrAlt: "QR-код с адресом",
  done: "Готово",

  copy: "Копировать",
  copyAmount: "Копировать сумму",
  copyAddress: "Копировать адрес",
  copied: "Скопировано",
  showQr: "Показать QR",
  copyAmountLabel: "Скопировать сумму",
  copyTxLabel: "Скопировать хеш транзакции",
  autoRefresh: "Страница обновится сама, когда перевод появится в сети",
  fundingTitle: "Не хватает USDT в выбранной сети?",
  fundingNote: "Сначала проверьте баланс и другие доступные способы оплаты. Bitpont — отдельный сервис обмена и мостов; он может взимать комиссию. Проверьте свежую котировку, минимальную сумму к получению, газ и срок счёта. Пополняйте только свой кошелёк, не адрес счёта. Вернитесь сюда, обновите счёт и баланс и оплатите самостоятельно. Ничего не отправляется автоматически.",

  details: "Детали заказа",
  item: "Товар",
  price: "Цена",
  networkFeeRow: "Надбавка за сеть",
  dependsOnNetwork: "зависит от сети",
  serviceFee: "Комиссия сервиса",
  validUntil: "Счёт действует до",

  confirmTitle: "Платёж найден, ждём подтверждения",
  confirmText: "Страницу можно закрыть — магазин узнает о подтверждении сам.",
  eta: {
    usdt_trc20: "обычно около минуты",
    usdt_bep20: "обычно меньше минуты",
  } as Record<string, string>,
  etaShort: { usdt_trc20: "~1 мин", usdt_bep20: "<1 мин", btc: "~20 мин", ltc: "~10 мин" } as Record<string, string>,
  etaDefault: "обычно несколько минут",
  etaBlocks: (min: number) => `обычно ~${min} мин`,

  rowWaiting: "Ждём",
  rowOrder: "Заказ",
  rowReceived: "Получено",
  rowAmount: "Сумма",
  rowNetwork: "Сеть",
  rowTx: "Транзакция",
  openIn: (name: string) => `Открыть в ${name}`,

  paidAt: (when: string) => `Оплачено ${when}`,
  paidLateHead: "Оплачено с опозданием",
  paidText: "Магазин уже знает об оплате.",
  paidLateText: "Перевод пришёл уже после срока счёта и засчитан. Магазин знает об оплате.",
  overpaid: (x: string) => `Пришло на ${x} больше — по возврату `,
  contactShop: "свяжитесь с магазином",
  backToShop: "Вернуться в магазин",

  expiredTitle: "Время на оплату вышло",
  expiredText: "Новые переводы на этот адрес не отправляйте. Чтобы оплатить, оформите заказ заново.",
  expiredTextNoAddress: "Чтобы оплатить, оформите заказ заново.",
  alreadySent: "Уже отправили?",
  lateWindow: (h: number) => `Перевод засчитаем, если он придёт в течение ${h} ${h % 10 === 1 && h % 100 !== 11 ? "часа" : "часов"}.`,

  underFinalTitle: "Пришло не всё",
  underFinalText: (a: string, b: string) =>
    `Срок оплаты вышел, а пришло ${a} из ${b}. Новые переводы на этот адрес не отправляйте — напишите магазину, он решит, как быть.`,
  reviewTitle: "Платёж получен и проверяется",
  reviewText: "Магазин проверяет перевод. Если понадобится что-то уточнить, он свяжется с вами.",
  cancelledTitle: "Счёт отменён",
  cancelledText: "Переводы на этот счёт не отправляйте. Чтобы оплатить, оформите заказ заново.",
  refundedTitle: "Платёж возвращён",
  refundedText: "Магазин оформил возврат. Вопросы — в поддержку магазина.",

  support: (order: string) => `Поддержка магазина · заказ #${order}`,
  supportShort: "Поддержка магазина",
  testnet: "Тестовый режим.",
  testnetText: "Платите только тестовыми монетами: настоящие деньги здесь пропадут.",
  poweredBy: "Работает на",

  linkPay: "Оплатить",
  linkAmount: (unit: string) => `Сумма, ${unit}`,
  linkMin: (x: string) => `Не меньше ${x}`,
  linkNote: "Дальше выберете монету и сеть. Перевод идёт напрямую магазину.",
  linkFailed: "Не получилось создать счёт. Попробуйте ещё раз.",
  linkNoRate: "Курс валюты сейчас недоступен. Попробуйте через несколько минут.",
  linkTooMany: "Слишком много попыток. Попробуйте через несколько минут.",
  linkGoneTitle: "Ссылка не работает",
  linkGoneText: "Её выключили, или в адресе ошибка. Попросите у магазина новую.",

  topUpTitle: "Пополнение баланса",
  topUpText: "Это ваш постоянный адрес. Переводите на него любую сумму, когда удобно.",
  topUpMin: (x: string) => `Отправляйте от ${x}.`,
  topUpFee: (x: string) => `Из каждого пополнения вычитаем ${x} за сеть.`,
  topUpRate: "Зачислим в долларах по курсу на момент перевода.",
  yourAddress: "Ваш адрес",
  topUps: "Пополнения",
  topUpsEmpty: "Перевод появится здесь сам.",
  topUpState: { detected: "ждём подтверждения", credited: "зачислено", review: "на проверке", rejected: "не зачислено", dropped: "отменён сетью" } as Record<string, string>,
  topUpGoneTitle: "Адрес не найден",
  topUpGoneText: "Проверьте ссылку или возьмите новую в магазине.",

  notFoundTitle: "Счёт не найден",
  notFoundText: "Проверьте ссылку или вернитесь в магазин и оформите заказ заново.",
  offline: "Нет связи с сервером, пробуем снова…",
  dateAt: "в",
};

export type Dict = typeof ru;

const en: Dict = {
  order: (n) => `Order #${n}`,
  noNetwork: "No network yet",
  change: "change",
  changeNetwork: "Change network",

  toPay: "To pay",
  mustArrive: "Must arrive exactly",
  topUp: "Pay the rest",
  received: "Received",
  paid: "Paid",
  invoice: "Invoice",
  arrived: "Arrived",

  feeDepends: "+ network surcharge — depends on the coin",
  networkFee: (fee) => `${fee} network`,

  subUnder: (a, b) => `${a} of ${b} has arrived`,
  subConfirm: "Paid in full, waiting for the network",
  subPaid: "Paid in full",
  subExpired: (when) => `Not paid · expired ${when}`,
  subUnderFinal: (b) => `of ${b} · payment time is over`,
  subReview: "Paid in full, being checked",
  subCancelled: "Invoice cancelled",
  subRefunded: "Payment refunded",

  tab: {
    loading: "Payment",
    net: "Choose a network",
    pay: "Waiting for transfer",
    under: "Waiting for the rest",
    confirm: "Confirming",
    review: "Payment being checked",
    paid: "Paid",
    paidLate: "Paid late",
    expired: "Invoice expired",
    underFinal: "Not paid in full",
    cancelled: "Invoice cancelled",
    refunded: "Payment refunded",
  },

  stepPick: "Choose a network",
  stepNet: "Network",
  stepTransfer: "Transfer",
  stepWait: "Waiting for transfer",
  stepWaitTopUp: "Waiting for the rest",
  stepConfirm: "Confirmations",
  stepDone: "Done",
  stepPaid: "Paid",
  stepPaidLate: "Paid late",
  stepExpired: "Invoice expired",
  stepUnderFinal: "Not paid in full",
  stepReview: "Checking",
  stepCancelled: "Invoice cancelled",
  stepRefunded: "Refunded",
  left: (t) => `${t} left`,

  pickTitle: "How would you like to pay?",
  walletFee: "Your wallet or exchange charges its own fee",
  pickNet: (name) => `${name} network`,
  rateLocked: "The BTC and LTC rate is locked until the timer ends.",
  direct: "The transfer goes straight to the shop — SudoPay never holds the money.",
  pickFailed: "Couldn't choose this network. Try again or pick another one.",
  rateUnavailable: "The exchange rate is unavailable right now. Try in a minute or pick another network.",

  shopAddress: "Shop address",
  only: (what) => `Only ${what}`,
  checkEnds: "Check the start and the end:",
  wrongNetwork: "Another network or coin — the transfer will be lost.",
  wrongNetworkShort: "Another network or coin — the transfer will be lost",
  fromExchange: "Paying from an exchange?",
  fromExchangeText: "It will deduct its own fee — enter the amount with that in mind.",
  sendInTime: "Send before the timer ends. Exchange delayed the withdrawal? That's fine, we'll wait.",
  noQrReader: "Exchange can't read QR? Copy the address.",
  cantTopUp: "Can't pay the rest?",
  writeShop: (order) => `Write to the shop · order #${order}`,
  scanOrCopy: "Scan the QR in your wallet or copy the address and amount",
  qrOnlyAddress: "The QR holds only the address — enter the amount by hand",
  qrTitle: "Address QR",
  qrAlt: "QR code with the address",
  done: "Done",

  copy: "Copy",
  copyAmount: "Copy amount",
  copyAddress: "Copy address",
  copied: "Copied",
  showQr: "Show QR",
  copyAmountLabel: "Copy the amount",
  copyTxLabel: "Copy the transaction hash",
  autoRefresh: "This page updates by itself when the transfer shows up on the network",
  fundingTitle: "Short of USDT on this network?",
  fundingNote: "Check your wallet balance and other accepted payment options first. Bitpont is a separate swap and bridge service and may charge fees. Check a fresh quote, minimum received, gas and invoice expiry. Fund your own wallet, not the invoice address. Return here, refresh the invoice and wallet balance, and pay manually with wallet approval. Nothing is sent automatically.",

  details: "Order details",
  item: "Item",
  price: "Price",
  networkFeeRow: "Network surcharge",
  dependsOnNetwork: "depends on the network",
  serviceFee: "Service fee",
  validUntil: "Invoice valid until",

  confirmTitle: "Payment found, waiting for confirmation",
  confirmText: "You can close this page — the shop will learn about the confirmation by itself.",
  eta: {
    usdt_trc20: "usually about a minute",
    usdt_bep20: "usually under a minute",
  },
  etaShort: { usdt_trc20: "~1 min", usdt_bep20: "<1 min", btc: "~20 min", ltc: "~10 min" },
  etaDefault: "usually a few minutes",
  etaBlocks: (min) => `usually ~${min} min`,

  rowWaiting: "Waiting",
  rowOrder: "Order",
  rowReceived: "Received",
  rowAmount: "Amount",
  rowNetwork: "Network",
  rowTx: "Transaction",
  openIn: (name) => `Open in ${name}`,

  paidAt: (when) => `Paid ${when}`,
  paidLateHead: "Paid late",
  paidText: "The shop already knows about the payment.",
  paidLateText: "The transfer arrived after the invoice expired and has been counted. The shop knows about the payment.",
  overpaid: (x) => `${x} more arrived than needed — for a refund, `,
  contactShop: "contact the shop",
  backToShop: "Back to the shop",

  expiredTitle: "Time to pay is over",
  expiredText: "Don't send new transfers to this address. To pay, place the order again.",
  expiredTextNoAddress: "To pay, place the order again.",
  alreadySent: "Already sent?",
  lateWindow: (h) => `We'll count the transfer if it arrives within ${h} ${h === 1 ? "hour" : "hours"}.`,

  underFinalTitle: "Not paid in full",
  underFinalText: (a, b) =>
    `The time to pay is over and ${a} of ${b} has arrived. Don't send new transfers to this address — write to the shop, they will decide what to do.`,
  reviewTitle: "Payment received and being checked",
  reviewText: "The shop is checking the transfer. If anything needs clarifying, they will contact you.",
  cancelledTitle: "Invoice cancelled",
  cancelledText: "Don't send transfers for this invoice. To pay, place the order again.",
  refundedTitle: "Payment refunded",
  refundedText: "The shop has refunded the payment. Questions go to the shop's support.",

  support: (order) => `Shop support · order #${order}`,
  supportShort: "Shop support",
  testnet: "Test mode.",
  testnetText: "Pay with testnet coins only: real money sent here will be lost.",
  poweredBy: "Powered by",

  linkPay: "Pay",
  linkAmount: (unit) => `Amount, ${unit}`,
  linkMin: (x) => `At least ${x}`,
  linkNote: "Next you'll pick a coin and network. The transfer goes straight to the shop.",
  linkFailed: "Couldn't create the invoice. Try again.",
  linkNoRate: "The exchange rate is unavailable right now. Try in a few minutes.",
  linkTooMany: "Too many attempts. Try again in a few minutes.",
  linkGoneTitle: "This link doesn't work",
  linkGoneText: "It was turned off, or there's a typo in the address. Ask the shop for a new one.",

  topUpTitle: "Balance top-up",
  topUpText: "This is your permanent address. Send any amount to it whenever you like.",
  topUpMin: (x) => `Send at least ${x}.`,
  topUpFee: (x) => `We take ${x} from each top-up for the network.`,
  topUpRate: "It's credited in dollars at the rate when the transfer is made.",
  yourAddress: "Your address",
  topUps: "Top-ups",
  topUpsEmpty: "Your transfer will show up here by itself.",
  topUpState: { detected: "confirming", credited: "credited", review: "being checked", rejected: "not credited", dropped: "dropped by the network" },
  topUpGoneTitle: "Address not found",
  topUpGoneText: "Check the link, or get a new one from the shop.",

  notFoundTitle: "Invoice not found",
  notFoundText: "Check the link, or go back to the shop and place the order again.",
  offline: "No connection to the server, retrying…",
  dateAt: "at",
};

export const dicts: Record<Lang, Dict> = { ru, en };
