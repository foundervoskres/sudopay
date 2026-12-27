import { fromUnits, formatCents } from "../money/decimal.js";
import { NETWORKS, type NetworkId } from "../money/networks.js";

/**
 * Every Telegram message, in both languages. The first line says what happened and how much: it is
 * all a push shows. The dot: green = money came, yellow = needs a look, red = urgent, blue = a summary.
 */

export type Lang = "en" | "ru";

export interface Message {
  dot: "green" | "yellow" | "red" | "blue";
  title: string;
  /** `code`: an address, copied with a tap. */
  lines: (string | { code: string })[];
  /** `to`: an admin page; `url`: anywhere else. */
  buttons?: ({ text: string; to: string } | { text: string; url: string })[];
}

interface InvoiceRef {
  id: string;
  order_id: string | null;
  description: string | null;
}
interface Coins {
  network: NetworkId;
  /** In the coin's smallest units. */
  amount: string;
}

const CHAIN = { tron: "TRON", bsc: "BNB Chain", bitcoin: "Bitcoin", litecoin: "Litecoin" } as const;
const chainOf = (n: NetworkId) => CHAIN[NETWORKS[n].chain];
const assetOn = (n: NetworkId) => `${NETWORKS[n].asset} · ${chainOf(n)}`;
const coins = (p: Coins) => `${fromUnits(BigInt(p.amount), NETWORKS[p.network].decimals)} ${assetOn(p.network)}`;
const usd = (cents: number) => `$${formatCents(cents).replace(/\B(?=(\d{3})+\.)/g, ",")}`;
const pick = (l: Lang) => (en: string, ru: string) => (l === "ru" ? ru : en);

function invoiceName(l: Lang, i: InvoiceRef): string {
  const t = pick(l);
  if (i.order_id) return t(`Order ${i.order_id}`, `Заказ ${i.order_id}`);
  return i.description?.slice(0, 100) || t(`Invoice ${i.id}`, `Счёт ${i.id}`);
}

const testCoins = (l: Lang, testnet: boolean) => (testnet ? [pick(l)("Test coins, not real money", "Тестовые монеты, не настоящие деньги")] : []);
const tx = (l: Lang, url: string | null) => (url ? [{ text: pick(l)("Transaction ↗", "Транзакция ↗"), url }] : []);
const decide = (l: Lang, to = "/admin") => [{ text: pick(l)("Decide in the admin", "Решить в админке"), to }];
const notYou = (l: Lang) => pick(l)("Wasn't you? Change your password and turn on 2FA now.", "Это были не вы? Сразу смените пароль и включите 2FA.");
const access = (l: Lang) => [{ text: pick(l)("Open access settings", "Открыть настройки доступа"), to: "/admin/settings/access" }];

export function linked(l: Lang): Message {
  const t = pick(l);
  return {
    dot: "green",
    title: t("Chat linked", "Чат привязан"),
    lines: [t("Payments and everything that needs your attention will come here.", "Сюда будут приходить оплаты и всё, что требует внимания.")],
  };
}

export function paid(l: Lang, d: { invoice: InvoiceRef; amountCents: number; price?: { amount: string; currency: string } | null; late: boolean; payments: Coins[]; testnet: boolean; txUrl: string | null }): Message {
  const t = pick(l);
  const sum = d.price ? `${d.price.amount.replace(/\B(?=(\d{3})+(?!\d))(?<!\.\d*)/g, ",")} ${d.price.currency} (${usd(d.amountCents)})` : usd(d.amountCents);
  return {
    dot: "green",
    title: t(`Paid ${sum}`, `Оплачено ${sum}`),
    lines: [...testCoins(l, d.testnet), invoiceName(l, d.invoice), ...d.payments.map(coins), ...(d.late ? [t("Paid after the invoice expired", "Оплата пришла после срока счёта")] : [])],
    buttons: [{ text: t("Open invoice", "Открыть счёт"), to: `/admin/invoices/${d.invoice.id}` }, ...tx(l, d.txUrl)],
  };
}

export function topUp(l: Lang, d: { customerId: string; creditedCents: number; payment: Coins; testnet: boolean; txUrl: string | null }): Message {
  const t = pick(l);
  return {
    dot: "green",
    title: t(`Top-up ${usd(d.creditedCents)}`, `Пополнение ${usd(d.creditedCents)}`),
    lines: [...testCoins(l, d.testnet), t(`Customer ${d.customerId}`, `Клиент ${d.customerId}`), coins(d.payment)],
    buttons: [{ text: t("Open top-ups", "Открыть пополнения"), to: "/admin/topups" }, ...tx(l, d.txUrl)],
  };
}

export function underpaid(l: Lang, d: { invoice: InvoiceRef; receivedCents: number; totalCents: number }): Message {
  const t = pick(l);
  return {
    dot: "yellow",
    title: t(`Underpaid by ${usd(d.totalCents - d.receivedCents)}`, `Недоплата ${usd(d.totalCents - d.receivedCents)}`),
    lines: [invoiceName(l, d.invoice), t(`Got ${usd(d.receivedCents)} of ${usd(d.totalCents)}`, `Пришло ${usd(d.receivedCents)} из ${usd(d.totalCents)}`)],
    buttons: decide(l, `/admin/invoices/${d.invoice.id}`),
  };
}

export function closedInvoice(l: Lang, d: { invoice: InvoiceRef; payment: Coins }): Message {
  const t = pick(l);
  return {
    dot: "yellow",
    title: t("Payment to a closed invoice", "Платёж по закрытому счёту"),
    lines: [
      coins(d.payment),
      invoiceName(l, d.invoice),
      t("The invoice doesn't wait for this money: it expired, was cancelled or was made in test mode.", "Счёт не ждёт этих денег: он истёк, отменён или создан в тестовом режиме."),
    ],
    buttons: decide(l),
  };
}

export function held(l: Lang, d: { payment: Coins; from: string | null; risk: boolean; invoiceId: string | null }): Message {
  const t = pick(l);
  return {
    dot: "yellow",
    title: d.risk ? t("Payment held: high AML risk", "Платёж задержан: высокий AML-риск") : t("Payment held: AML check failed", "Платёж задержан: AML-проверка не прошла"),
    lines: [coins(d.payment), ...(d.from ? [t("Sender", "Отправитель"), { code: d.from }] : [t("Sender unknown", "Отправитель неизвестен")])],
    buttons: decide(l, d.invoiceId ? `/admin/invoices/${d.invoiceId}` : undefined),
  };
}

/** Reasons the sweepers give (they are stored and logged in English). */
const SWEEP_REASON_RU: Record<string, string> = {
  "gas top-up failed": "не прошёл перевод газа",
  "gas top-up reverted": "не прошёл перевод газа",
  "USDT transfer failed (out of energy or reverted)": "перевод USDT не прошёл (не хватило энергии или отклонён)",
  "USDT transfer reverted": "перевод USDT отклонён сетью",
  "transaction not mined for 30 minutes": "транзакция 30 минут не попадает в блок",
};

export function sweepReview(l: Lang, d: { network: NetworkId; address: string; reason: string }): Message {
  const t = pick(l);
  return {
    dot: "yellow",
    title: t("Collection needs a look", "Сбор требует проверки"),
    lines: [assetOn(d.network), t(`Reason: ${d.reason}`, `Причина: ${SWEEP_REASON_RU[d.reason] ?? d.reason}`), t("From address", "С адреса"), { code: d.address }],
    buttons: [{ text: t("Open wallet", "Открыть кошелёк"), to: "/admin/wallet" }],
  };
}

export function stuckTransfers(l: Lang, d: { network: NetworkId; payments: number; amount: string; hostPays: boolean }): Message {
  const t = pick(l);
  return {
    dot: "red",
    title: t(`${coins(d)} has not reached your wallet`, `${coins(d)} не дошли до вашего кошелька`),
    lines: [
      t(`Payments waiting for more than 30 minutes: ${d.payments}`, `Платежей, которые ждут больше 30 минут: ${d.payments}`),
      d.hostPays
        ? t("The money is safe. We have been told too and are looking into it.", "Деньги в безопасности. Нам тоже пришло уведомление, разбираемся.")
        : t("The usual reason is an empty gas wallet.", "Обычная причина: на газовом кошельке пусто."),
    ],
    buttons: [{ text: t("Open wallet", "Открыть кошелёк"), to: "/admin/wallet" }],
  };
}

export function chainGap(l: Lang, d: { network: NetworkId; hours: number; invoices: number }): Message {
  const t = pick(l);
  const chain = chainOf(d.network);
  return {
    dot: "yellow",
    title: t(`${chain}: ${d.hours} h not read`, `${chain}: пропущено ${d.hours} ч`),
    lines: [
      t("The server was off too long, payments from that time may be missing.", "Сервер был выключен слишком долго, платежи за это время могли не попасть в админку."),
      t(`Invoices to check: ${d.invoices}`, `Проверьте счета: ${d.invoices}`),
    ],
    buttons: [{ text: t("Open overview", "Открыть обзор"), to: "/admin" }],
  };
}

export function collectAddressChanged(l: Lang, d: { network: NetworkId; address: string; prev: string | null }): Message {
  const t = pick(l);
  return {
    dot: "red",
    title: t("Collection address changed", "Адрес сбора изменён"),
    lines: [assetOn(d.network), t("New", "Новый"), { code: d.address }, ...(d.prev ? [t("Was", "Был"), { code: d.prev }] : []), notYou(l)],
    buttons: access(l),
  };
}

export function modeChanged(l: Lang, d: { testnet: boolean }): Message {
  const t = pick(l);
  return {
    dot: d.testnet ? "red" : "green",
    title: d.testnet ? t("Test mode is on", "Включён тестовый режим") : t("Real money is on", "Включены настоящие деньги"),
    lines: [
      d.testnet
        ? t("Real payments are not accepted, and new invoices are paid with free test coins.", "Настоящие платежи не принимаются, а новые счета оплачиваются бесплатными тестовыми монетами.")
        : t("The shop takes real payments again.", "Магазин снова принимает настоящие платежи."),
      notYou(l),
    ],
    buttons: access(l),
  };
}

export function walletKeyChanged(l: Lang, d: { network: NetworkId; firstAddress: string }): Message {
  const t = pick(l);
  return {
    dot: "red",
    title: t(`${chainOf(d.network)} wallet key changed`, `Ключ кошелька ${chainOf(d.network)} изменён`),
    lines: [t("First address", "Первый адрес"), { code: d.firstAddress }, notYou(l)],
    buttons: access(l),
  };
}

export function lowGas(l: Lang, d: { network: NetworkId; balance: string; coin: string; address: string; lasts: number }): Message {
  const t = pick(l);
  return {
    dot: "red",
    title: t("Gas is running out", "Заканчивается газ"),
    lines: [
      t(`${d.balance} ${d.coin} left · ${chainOf(d.network)}`, `Осталось ${d.balance} ${d.coin} · ${chainOf(d.network)}`),
      d.lasts ? t(`Enough for about ${d.lasts} more collection${d.lasts === 1 ? "" : "s"}`, `Хватит примерно на ${d.lasts} ${d.lasts === 1 ? "сбор" : "сбора"}`) : t("Not enough for the next collection", "На следующий сбор не хватит"),
      t(`Send ${d.coin} to this address or USDT collection will stop:`, `Пополните адрес в ${d.coin}, иначе сбор USDT остановится:`),
      { code: d.address },
    ],
  };
}

export function sourcesSilent(l: Lang, d: { network: NetworkId }): Message {
  const t = pick(l);
  return {
    dot: "yellow",
    title: t(`No connection to ${chainOf(d.network)} for 15 minutes`, `Нет связи с ${chainOf(d.network)} 15 минут`),
    lines: [
      t(
        "New payments aren't visible yet. Nothing is lost: the server will catch up once the connection is back.",
        "Новые платежи пока не видны. Деньги не потеряются: сервер дочитает всё, когда связь вернётся.",
      ),
    ],
    buttons: [{ text: t("System status", "Состояние системы"), to: "/admin/health" }],
  };
}

export function sourcesBack(l: Lang, d: { network: NetworkId }): Message {
  return { dot: "green", title: pick(l)(`${chainOf(d.network)} is connected again`, `Связь с ${chainOf(d.network)} восстановлена`), lines: [] };
}

interface Total {
  n: number;
  sum: number;
}
export function summary(l: Lang, d: { invoices: Total; topUps: Total; waiting: number }): Message {
  const t = pick(l);
  const total = usd(d.invoices.sum + d.topUps.sum);
  return {
    dot: "blue",
    title: t(`Last 24 hours: ${total}`, `Итоги за сутки: ${total}`),
    lines: [
      t(`Invoices: ${d.invoices.n}, ${usd(d.invoices.sum)}`, `Счета: ${d.invoices.n} на ${usd(d.invoices.sum)}`),
      ...(d.topUps.n ? [t(`Top-ups: ${d.topUps.n}, ${usd(d.topUps.sum)}`, `Пополнения: ${d.topUps.n} на ${usd(d.topUps.sum)}`)] : []),
      ...(d.waiting ? [t(`Waiting for your decision: ${d.waiting}`, `Ждут вашего решения: ${d.waiting}`)] : []),
    ],
    buttons: [{ text: t("Open overview", "Открыть обзор"), to: "/admin" }],
  };
}

/** The install command takes the latest release and keeps the data. */
const UPDATE_COMMAND = "curl -fsSL https://raw.githubusercontent.com/foundervoskres/sudopay/main/install.sh | sh";

export function newVersion(l: Lang, d: { version: string; url: string; current: string }): Message {
  const t = pick(l);
  return {
    dot: "blue",
    title: t(`SudoPay ${d.version} is out`, `Вышла SudoPay ${d.version}`),
    lines: [
      t(`You have ${d.current}. To update, run this on your server as root, your data is kept:`, `У вас ${d.current}. Чтобы обновить, выполните на сервере от root, данные останутся:`),
      { code: UPDATE_COMMAND },
    ],
    buttons: [{ text: t("What's new", "Что нового"), url: d.url }],
  };
}

export function backupFile(l: Lang, d: { bytes: number; hosted: boolean }): Message {
  const t = pick(l);
  const size = d.bytes < 1_000_000 ? `${Math.max(1, Math.round(d.bytes / 1000))} ${t("KB", "КБ")}` : `${(d.bytes / 1_000_000).toFixed(1)} ${t("MB", "МБ")}`;
  return {
    dot: "blue",
    title: t("Shop backup", "Бэкап магазина"),
    lines: [
      t(`${size} · opens with your admin password`, `${size} · открывается паролем от админки`),
      ...(d.hosted ? [] : [t("If the server is gone: install SudoPay on a new one and pick “Restore from backup”.", "Если сервер пропал: поставьте SudoPay на новый и выберите «Восстановить из бэкапа».")]),
    ],
  };
}

export function backupFailed(l: Lang, d: { reason: "no_key" | "too_big" | "r2"; text: string | null }): Message {
  const t = pick(l);
  return {
    dot: "yellow",
    title: t("Daily backup was not sent", "Бэкап не отправлен"),
    lines: [
      d.reason === "no_key"
        ? t("Log in to the admin again: the server needs your password to lock the file.", "Войдите в админку заново: серверу нужен ваш пароль, чтобы закрыть файл.")
        : d.reason === "r2"
          ? t(`Cloudflare R2 didn't take the file: ${d.text}. The server tries again every hour.`, `Cloudflare R2 не принял файл: ${d.text}. Сервер пробует снова каждый час.`)
          : t("The file is over 50 MB, Telegram doesn't take it. Download it in the admin.", "Файл больше 50 МБ, Telegram такой не берёт. Скачайте его в админке."),
    ],
    buttons: [{ text: t("Open backup", "Открыть бэкап"), to: "/admin/settings/backup" }],
  };
}

/** Settings are as old as the copy: an address changed since then is the old one again. */
export function restoredFromBackup(l: Lang, d: { addresses: { network: NetworkId; address: string }[] }): Message {
  const t = pick(l);
  return {
    dot: "yellow",
    title: t("Restored from a backup", "Магазин восстановлен из бэкапа"),
    lines: [
      t("The password, keys and settings are as they were when the copy was made. Check your wallets:", "Пароль, ключи и настройки теперь такие, как в день копии. Проверьте свои кошельки:"),
      ...d.addresses.flatMap((a) => [assetOn(a.network), { code: a.address }]),
    ],
    buttons: [{ text: t("Open wallet", "Открыть кошелёк"), to: "/admin/wallet" }],
  };
}
