// Where to get testnet coins. Every faucet link lives here; the block shows only in testnet mode
// (wizard «Газ», Settings → Networks; linked from System status).

import type { NetworkId } from "./api";
import type { Lang } from "./i18n";

type Text = Record<Lang, string>;

export interface FaucetLink {
  label: Text;
  href: string;
}

export interface TestnetItem {
  id: string;
  coin: string;
  /** Whose logo to show. */
  network: NetworkId;
  /** What it is for. */
  what: Text;
  links: FaucetLink[];
  /** Which address/contract to show next to it (with copy). */
  show?: "gas_evm" | "gas_tron" | "token_bep20" | "token_trc20";
  /** Bot command; "{address}" is replaced with the shown gas address. */
  command?: string;
  note?: Text;
  /** Not available at all (shown as such). */
  unavailable?: boolean;
}

export const TESTNET_ITEMS: TestnetItem[] = [
  {
    id: "tbnb",
    coin: "tBNB",
    network: "usdt_bep20",
    what: { ru: "газ BSC testnet — на сбор USDT BEP20", en: "BSC testnet gas — pays for BEP20 USDT collection" },
    show: "gas_evm",
    links: [
      { label: { ru: "Telegram-бот @bnbchain_official_bot", en: "Telegram bot @bnbchain_official_bot" }, href: "https://t.me/bnbchain_official_bot" },
      { label: { ru: "Кран BNB Chain", en: "BNB Chain faucet" }, href: "https://www.bnbchain.org/en/testnet-faucet" },
    ],
    note: {
      ru: "Бот работает без условий. Официальный кран может попросить немного настоящего BNB на кошельке.",
      en: "The bot has no conditions. The official faucet may ask for a small mainnet BNB balance.",
    },
  },
  {
    id: "usdt_bep20",
    coin: "USDT BEP20 (test)",
    network: "usdt_bep20",
    what: { ru: "тестовый USDT, чтобы оплатить счёт в BSC testnet", en: "test USDT to pay an invoice on BSC testnet" },
    show: "token_bep20",
    links: [{ label: { ru: "Кран BNB Chain (токен USDT)", en: "BNB Chain faucet (USDT token)" }, href: "https://www.bnbchain.org/en/testnet-faucet" }],
    note: {
      ru: "Свой тестовый токен можно задать в SUDOPAY_TESTNET_BSC_TOKEN (скрипт scripts/testnet/deploy-test-usdt.ts).",
      en: "A self-deployed test token can be set with SUDOPAY_TESTNET_BSC_TOKEN (scripts/testnet/deploy-test-usdt.ts).",
    },
  },
  {
    id: "trx_nile",
    coin: "TRX Nile",
    network: "usdt_trc20",
    what: { ru: "газ TRON Nile — на сбор USDT TRC20", en: "TRON Nile gas — pays for TRC20 USDT collection" },
    show: "gas_tron",
    command: "!nile {address}",
    links: [
      { label: { ru: "Кран nileex.io", en: "nileex.io faucet" }, href: "https://nileex.io/join/getJoinPage" },
      { label: { ru: "Бот TRON для разработчиков", en: "TRON developer bot" }, href: "https://developers.tron.network/docs/getting-testnet-tokens-on-tron" },
    ],
  },
  {
    id: "usdt_trc20",
    coin: "USDT Nile (test)",
    network: "usdt_trc20",
    what: { ru: "тестовый USDT, чтобы оплатить счёт в TRON Nile", en: "test USDT to pay an invoice on TRON Nile" },
    show: "token_trc20",
    command: "!nile_usdt <address>",
    links: [
      { label: { ru: "Кран nileex.io", en: "nileex.io faucet" }, href: "https://nileex.io/join/getJoinPage" },
      { label: { ru: "Бот TRON для разработчиков", en: "TRON developer bot" }, href: "https://developers.tron.network/docs/getting-testnet-tokens-on-tron" },
    ],
    note: { ru: "Свой токен — в SUDOPAY_TESTNET_TRON_TOKEN.", en: "Your own token: SUDOPAY_TESTNET_TRON_TOKEN." },
  },
  {
    id: "tbtc",
    coin: "tBTC testnet4",
    network: "btc",
    what: { ru: "чтобы оплатить счёт в BTC testnet4", en: "to pay an invoice on BTC testnet4" },
    links: [
      { label: { ru: "mempool.space (вход через GitHub)", en: "mempool.space (GitHub login)" }, href: "https://mempool.space/testnet4/faucet" },
      { label: { ru: "coinfaucet.eu", en: "coinfaucet.eu" }, href: "https://coinfaucet.eu/en/btc-testnet4/" },
    ],
  },
  {
    id: "ltc",
    coin: "LTC testnet",
    network: "ltc",
    what: { ru: "недоступно: для тестовой сети Litecoin нет публичного индексатора", en: "not available: Litecoin testnet has no public indexer" },
    links: [],
    unavailable: true,
  },
  {
    id: "catfee",
    coin: "CatFee Nile",
    network: "usdt_trc20",
    what: {
      ru: "проверить аренду энергии TRON: ключ и секрет — в Настройки → Кошелёк → Энергия TRON",
      en: "test TRON energy rental: key and secret go to Settings → Wallet → TRON energy",
    },
    links: [
      { label: { ru: "Кабинет CatFee Nile", en: "CatFee Nile dashboard" }, href: "http://v2.tron-nile.catfee.io" },
      { label: { ru: "API nile.catfee.io", en: "API nile.catfee.io" }, href: "https://nile.catfee.io" },
    ],
  },
];
