import { FREE_DAYS, PLANS } from "./billing.js";
import { html, type Html } from "./html.js";
import type { Lang } from "./texts.js";

/**
 * Pages that compare SudoPay with others, and guides. This is the English set; compare-ru.ts and compare-uk.ts say the same.
 * Every line about another product was checked on its own pages on the date below; the links are
 * at the bottom of each page. Check them again before changing a number.
 */

/** Plain text, or a piece with links. */
type Text = string | Html;
export interface Table {
  head: string[];
  rows: (readonly [string, ...Text[]])[];
}
export interface Part {
  title: string;
  text?: Text[];
  list?: Text[];
  /** A numbered list. */
  steps?: Text[];
  table?: Table;
  /** Under the table. */
  note?: Text;
}
export interface Compare {
  path: string;
  /** In the footer and between these pages. */
  link: string;
  /** The tab and the search result. */
  tab: string;
  text: string;
  h1: string;
  lead: string;
  table: Table;
  parts: Part[];
  sources: (readonly [name: string, url: string])[];
}
/** The words around the pages, in one language. */
export interface CompareUi {
  tryFree: string;
  demo: string;
  glance: string;
  tryIt: string;
  ownTitle: string;
  ownText: string;
  ownMore: string;
  install: string;
  hosted: string;
  look: (demo: string, code: string) => Html;
  next: string;
  checked: (date: string) => string;
}
/** All the pages in one language: the same paths in the same order as English. */
export interface CompareSet {
  ui: CompareUi;
  pages: Compare[];
}

/** The day every line about another product was checked. */
export const CHECKED = Date.UTC(2026, 11, 21);
export const month = Number(PLANS.month.usd);
export const year = Number(PLANS.year.usd);
const HOSTED = `Free until the first payment and for ${FREE_DAYS} days after it, then $${month} a month or $${year} a year.`;
export const a = (path: string, text: string) => html`<a href="${path}">${text}</a>`;
/** A page of this site in a language: English has no `?lang`. */
export const at = (path: string, lang: Lang) => (lang === "en" ? path : `${path}?lang=${lang}`);

export const BTCPAY = "/btcpay-server-alternative";
export const NOWPAYMENTS = "/nowpayments-alternative";
export const SELF = "/self-hosted-crypto-payment-gateway";
export const USDT = "/how-to-accept-usdt-payments";
export const CRYPTOMUS = "/cryptomus-alternative";
export const API = "https://github.com/foundervoskres/sudopay/blob/main/docs/API.md";
export const CONNECT = "https://github.com/foundervoskres/sudopay#connect-your-shop";

const btcpay: Compare = {
  path: BTCPAY,
  link: "vs BTCPay Server",
  tab: "BTCPay Server alternative for USDT: SudoPay vs BTCPay",
  text: "SudoPay vs BTCPay Server: both are free, open source and self-hosted. BTCPay is Bitcoin-first; SudoPay takes USDT on TRON and BNB Chain out of the box.",
  h1: "SudoPay vs BTCPay Server",
  lead: "Both are free, open source under the MIT license and run on your own server, with no fee to anyone. BTCPay Server is built around Bitcoin and Lightning. SudoPay is built around USDT on TRON and BNB Chain, and takes Bitcoin and Litecoin too.",
  table: {
    head: ["", "SudoPay", "BTCPay Server"],
    rows: [
      ["Made for", "USDT on TRON and BNB Chain, plus Bitcoin and Litecoin", "Bitcoin and Lightning; other coins through integrations kept by their communities"],
      ["USDT on TRON", "Built in", "Through the “Tether USDt” plugin, kept by a separate community organization"],
      ["USDT on BNB Chain", "Built in", "Not among the plugin’s documented networks (TRON, Ethereum, Polygon)"],
      ["Bitcoin", "On-chain, straight to your wallet’s public key", "On-chain and Lightning"],
      ["Litecoin", "Built in", "Opt-in integration kept by its community"],
      ["Blockchain node", "None. Reads several public sources and moves to the next one if one fails; you can add your own", "Bitcoin Core (pruned by default) and NBXplorer on your server"],
      ["Server", "1 vCPU and 2 GB RAM are enough", "Their starting point: 2 virtual cores, 4 GB RAM, 50 GB SSD"],
      ["First start", "Ready after the setup wizard: nothing to sync", "The first sync may take 1–5 days; FastSync can cut it to hours"],
      ["Fee", "0%. You pay the network gas to forward USDT", "0%. You pay the network fee"],
      ["Refunds and payouts", "Refunds sent from your wallet and recorded in the admin. No payouts", "Built in: refunds and payouts"],
      ["Stores per server", "One", "Unlimited"],
      ["Ways to get paid", "Invoices by API or by hand, a reusable payment link, a permanent top-up address for each customer", "Invoices, payment requests, Point of Sale, crowdfunding"],
      ["Shop plugins", "WooCommerce, plus an API with signed webhooks", "WooCommerce, Shopify, Magento, PrestaShop, WHMCS, Odoo and more"],
      ["Checkout languages", "English and Russian", "20+"],
      ["Hosted option", `Ours: $${month} a month after a free period`, "Install it yourself or use a third-party host"],
      ["Around since", "First release in December 2026", "2017. About 8,000 stars and 200+ contributors on GitHub"],
    ],
  },
  parts: [
    {
      title: "Where BTCPay Server is better",
      list: [
        "Bitcoin done all the way: your own node checks every payment, and Lightning payments work too.",
        "Years in production and a large community. SudoPay is new: its first release was in December 2026.",
        "More built in: refunds, payouts, Point of Sale, crowdfunding, many stores on one server, a checkout in 20+ languages.",
        "More coins and more shop plugins: Monero, Litecoin and others through integrations; Shopify, Magento, WHMCS and others for shops.",
      ],
    },
    {
      title: "Where SudoPay is better",
      list: [
        "USDT is the main thing, not an add-on. TRON and BNB Chain are part of the core and were tested with real money, like Bitcoin and Litecoin.",
        "No node to run. A small server with 1 vCPU and 2 GB RAM is enough, and there is no blockchain to download.",
        "One command installs it with HTTPS. A wizard then asks for a login, the networks and your wallet addresses.",
        html`No server at all? We host it for you. ${HOSTED}`,
      ],
    },
    {
      title: "USDT on BTCPay Server",
      text: [
        "BTCPay Server’s own FAQ says Bitcoin is the only focus of the project and its core developers, and that other coins are maintained by their communities.",
        "USDT comes through the “Tether USDt” plugin from a separate GitHub organization. It takes USDT on TRON, Ethereum and Polygon. Its README says the default public TRON node is for demonstration and testing, and recommends your own node or a paid provider for production.",
        "SudoPay has USDT in the core. It reads TRON through three public sources and BNB Chain through two, and moves to the next one when a source fails. In the admin you can add your own source or API key.",
      ],
    },
    {
      title: "How SudoPay handles the money",
      text: [
        "Bitcoin and Litecoin go straight from the customer to your wallet. The server knows only your wallet’s public key, so it can’t spend them.",
        "USDT lands on a one-time address on your server, and the server sends it on to your wallet right after the payment. That transfer costs network gas: less than $0.01 on BNB Chain, about 7.5 TRX on TRON. You can add it to the customer’s invoice.",
      ],
    },
    {
      title: "Which one to pick",
      list: ["You mainly take Bitcoin, or you want Lightning: BTCPay Server.", "Your customers pay in USDT on TRON or BNB Chain: SudoPay."],
    },
  ],
  sources: [
    ["Altcoins FAQ", "https://docs.btcpayserver.org/FAQ/Altcoin/"],
    ["General FAQ", "https://docs.btcpayserver.org/FAQ/General/"],
    ["BTCPay vs others", "https://docs.btcpayserver.org/BTCPayVsOthers/"],
    ["Server specs", "https://docs.btcpayserver.org/Docker/specs/"],
    ["Synchronization FAQ", "https://docs.btcpayserver.org/FAQ/Synchronization/"],
    ["Third-party hosting", "https://docs.btcpayserver.org/Deployment/ThirdPartyHosting/"],
    ["Tether USDt plugin", "https://github.com/btcpayserver-tether/BTCPayServer.Plugins.USDt"],
    ["GitHub", "https://github.com/btcpayserver/btcpayserver"],
    ["btcpayserver.org", "https://btcpayserver.org/"],
  ],
};

const nowpayments: Compare = {
  path: NOWPAYMENTS,
  link: "vs NOWPayments",
  tab: "NOWPayments alternative without a percentage fee — SudoPay",
  text: "SudoPay vs NOWPayments: a managed service that takes a percentage of each payment, or an open-source gateway on your own server that takes nothing.",
  h1: "A NOWPayments alternative without a percentage fee",
  lead: `NOWPayments is a managed service: you open an account, and it takes a percentage of each payment, 1% to start. SudoPay is open-source software you run on your own server, and it takes nothing. If you’d rather not run a server, we host it for a flat $${month} a month.`,
  table: {
    head: ["", "SudoPay", "NOWPayments"],
    rows: [
      ["What it is", "An open-source program (MIT) on your server, or on our hosting", "A managed service with closed code"],
      ["Fee", `0% on your own server. On our hosting $${month} a month after a free period. Either way you pay the network gas to forward USDT`, "1% for payments without exchange; 1.5% for multi-currency, fixed-rate and fee-paid-by-customer payments; network fees on top. Custom offers from 0.3%"],
      ["Where the money goes", "Bitcoin and Litecoin straight to your wallet. USDT to a one-time address on the server, then on to your wallet right after the payment", "New accounts keep payments on a custody balance at NOWPayments by default. You can switch to having them sent to your wallet"],
      ["Account and checks", "On your own server: no account with anyone. On our hosting: an email", "An account. KYC when a transaction is marked as suspicious; KYC or KYB to work with fiat"],
      ["Coins", "USDT on TRON and BNB Chain, Bitcoin, Litecoin", "300+ cryptocurrencies, these four included"],
      ["Conversion and fiat", "None: you get the coin the customer paid with", "Conversion between coins, withdrawals in fiat to a bank account, card payments for customers on request"],
      ["Payouts and subscriptions", "No", "Mass payouts and recurring payments"],
      ["Shop plugins", "WooCommerce, plus an API with signed webhooks", "WooCommerce, WHMCS and others, plus an API"],
      ["Source code", "Open, MIT", "Closed"],
    ],
  },
  parts: [
    {
      title: "What a percentage costs",
      text: ["The service fee grows with your sales. Hosting and your own server don’t."],
      table: {
        head: ["Sales a month", "NOWPayments at 1%", "SudoPay hosted", "SudoPay on your server"],
        rows: [
          ["$3,000", "$30", `$${month}`, "$0 + your server"],
          ["$10,000", "$100", `$${month}`, "$0 + your server"],
          ["$50,000", "$500", `$${month}`, "$0 + your server"],
        ],
      },
      note: "NOWPayments says custom offers bring its rate down to 0.3%. Network fees are paid on both sides: with SudoPay, forwarding USDT costs less than $0.01 on BNB Chain and about 7.5 TRX on TRON, and you can add it to the customer’s invoice. On our hosting we pay the BNB Chain gas.",
    },
    {
      title: "Where NOWPayments is better",
      list: [
        "Many more coins, and conversion between them.",
        "Fiat: withdrawals to a bank account, and card payments for your customers if you ask them to turn it on.",
        "Mass payouts and recurring payments are built in.",
        "Nothing to run: no server, no updates, no backups. And there is a WHMCS plugin.",
      ],
    },
    {
      title: "Where SudoPay is better",
      list: [
        "No percentage. What you pay doesn’t grow with your sales.",
        "On your own server there is nobody between you and your customer: no account, no balance held for you, no checks by a middleman. Your legal and tax duties stay yours.",
        "The code is open. Read what it does with the money. If we disappeared, your server would keep working: there is no license to check and no server of ours to call.",
        "Bitcoin and Litecoin go straight to your wallet, on your server and on our hosting alike.",
      ],
    },
    {
      title: "How the money moves on our hosting",
      text: [
        "On our hosting the server is ours. Bitcoin and Litecoin still go straight from the customer to your wallet. USDT lands on your shop’s receiving wallet on our server and is sent on to the address you gave right after the payment. We hold no balance for you.",
        html`On your own server the same path runs on a machine only you control. More about it: ${a(SELF, "self-hosted crypto payment gateway")}.`,
      ],
    },
    {
      title: "Which one to pick",
      list: ["You need many coins, fiat, card payments or payouts: NOWPayments.", "You take USDT, Bitcoin or Litecoin and don’t want to give away a percentage: SudoPay."],
    },
  ],
  sources: [
    ["Fees", "https://nowpayments.io/help/about-nowpayments/about/what-are-your-fees"],
    ["Custody by default", "https://nowpayments.io/blog/getting-started-with-custody-balances-on-nowpayments"],
    ["Custody and custom offers", "https://nowpayments.io/custody"],
    ["KYC and AML", "https://nowpayments.io/help/security/kyc-aml/kyc-aml-procedure"],
    ["Supported coins", "https://nowpayments.io/supported-coins"],
    ["Mass payouts", "https://nowpayments.io/mass-payouts"],
    ["Subscriptions", "https://nowpayments.io/crypto-subscriptions"],
    ["Card payments", "https://nowpayments.io/fiat-on-ramp"],
    ["Plugins", "https://nowpayments.io/payment-tools"],
  ],
};

const self: Compare = {
  path: SELF,
  link: "Self-hosting",
  tab: "Self-hosted crypto payment gateway for USDT and BTC — SudoPay",
  text: "Open-source, self-hosted crypto payment gateway. Take USDT on TRON and BNB Chain, Bitcoin and Litecoin on your own server. 0% fee, no node, MIT license.",
  h1: "Self-hosted crypto payment gateway",
  lead: "SudoPay takes USDT on TRON and BNB Chain, Bitcoin and Litecoin on your own server. It is open source under the MIT license, takes no fee and needs no blockchain node.",
  table: {
    head: ["", "SudoPay", "BTCPay Server", "NOWPayments", "Cryptomus"],
    rows: [
      ["Runs on", "Your server", "Your server", "Their service", "Their service"],
      ["Fee", "0%", "0%", "1–1.5%; custom offers from 0.3%", "2% for new users, down to 0.4% by agreement"],
      ["USDT on TRON and BNB Chain", "Built in", "TRON through a community plugin", "Yes", "Yes"],
      ["Account", "None", "None", "Yes. KYC when a transaction is marked as suspicious", "Yes. KYC for all users"],
      ["Who holds the money", "You", "You", "A custody balance by default for new accounts, or sent to your wallet", "Your balance at Cryptomus; automatic withdrawal to your address is available"],
      ["Code", "Open, MIT", "Open, MIT", "Closed", "Closed"],
    ],
  },
  parts: [
    {
      title: "What self-hosted means",
      text: [
        "The payment page, the admin and the API run on a server you control. There is no account with us, no license to check and no server of ours to call. If the project stopped tomorrow, your server would keep working.",
        "Customers pay to addresses of your wallet or of your server. No processor stands in between, so nobody takes a percentage.",
      ],
    },
    {
      title: "What you need",
      list: [
        "A Linux server with 1 vCPU and 2 GB RAM. There is no node to sync, so no big disk either.",
        "A domain: point a subdomain like pay.example.com to the server.",
        "One command. It installs Docker if it’s missing, downloads SudoPay and gets an HTTPS certificate. A wizard then asks for a login, the networks and your wallet addresses.",
      ],
    },
    {
      title: "How the money moves",
      list: [
        "Bitcoin and Litecoin: you give SudoPay your wallet’s public key. Payments land in your wallet directly, and the server can’t spend them.",
        "USDT: every payment gets its own address on your server. Right after the payment the server sends the money on to your wallet. That costs network gas: less than $0.01 on BNB Chain, about 7.5 TRX on TRON.",
      ],
    },
    {
      title: "What you take on",
      list: [
        "The server is yours to look after. Updates are the same install command run again; a backup is made every day and can be sent off the server to Telegram or your own Cloudflare R2.",
        "If someone takes over the server, they can reach the USDT not yet sent on (usually the last few minutes) and the gas wallet, and point new payments elsewhere until you notice. Money already in your wallet is out of reach. Turn on 2FA.",
        "Limits: one server is one shop. No payouts, no automatic refunds, no Lightning, no card payments.",
      ],
    },
    {
      title: "No server? We host it",
      text: [
        `The same program, run by us. ${HOSTED}`,
        "On the hosting the server is ours: Bitcoin and Litecoin still go straight to your wallet, and USDT passes through your shop’s receiving wallet on our server before it is sent on to yours.",
      ],
    },
  ],
  sources: [
    ["BTCPay Server Altcoins FAQ", "https://docs.btcpayserver.org/FAQ/Altcoin/"],
    ["NOWPayments fees", "https://nowpayments.io/help/about-nowpayments/about/what-are-your-fees"],
    ["NOWPayments custody by default", "https://nowpayments.io/blog/getting-started-with-custody-balances-on-nowpayments"],
    ["NOWPayments KYC", "https://nowpayments.io/help/security/kyc-aml/kyc-aml-procedure"],
    ["Cryptomus fees", "https://cryptomus.com/fees/payment"],
    ["Cryptomus KYC", "https://cryptomus.com/faq/do-i-have-to-go-through-kyc"],
    ["Cryptomus terms", "https://cryptomus.com/tos"],
    ["Cryptomus automatic withdrawal", "https://cryptomus.com/faq/how-does-the-auto-withdrawal-feature-work"],
    ["Cryptomus networks", "https://cryptomus.com/faq/what-currencies-and-networks-does-your-service-support"],
  ],
};

const usdt: Compare = {
  path: USDT,
  link: "Accept USDT",
  tab: "How to accept USDT payments on your website without KYC",
  text: "Three ways to take USDT (TRC20 and BEP20) on a website: your wallet address, a payment processor or your own gateway. Fees, KYC and setup, step by step.",
  h1: "How to accept USDT payments on your website without KYC",
  lead: "There are three ways to take USDT on a website: show your wallet address, sign up with a payment processor, or run a payment gateway on your own server. Only the last one is automatic, takes no percentage and needs no account with anyone. Here is how they compare and how to set it up.",
  table: {
    head: ["", "Your wallet address", "A payment processor", "Your own gateway"],
    rows: [
      ["What it is", "An address and a QR code on the page", "A service like NOWPayments or Cryptomus", "A program on your server, like SudoPay"],
      ["Account and KYC", "None", "An account. NOWPayments asks for KYC when a transaction is marked as suspicious; Cryptomus asks all users", "None"],
      ["Fee", "0%", "A percentage of each payment: 1–1.5% at NOWPayments, 2% for new users at Cryptomus", "0%. You pay the network gas to forward USDT"],
      ["Who holds the money", "You", "Often a balance at the processor; sending it to your wallet can be turned on", "You"],
      ["Which order was paid", "You match transfers to orders by hand", "Known: each payment has its own address", "Known: each payment has its own address"],
      ["Wrong or late amounts", "You find them in the block explorer", "Handled by the processor", "The customer sees what is left to pay; late transfers count for 24 hours"],
      ["Shop plugins and API", "None", "Yes", "SudoPay: WooCommerce, WHMCS, an API with signed webhooks"],
      ["What you run", "Nothing", "Nothing", "A small server, or our hosting"],
    ],
  },
  parts: [
    {
      title: "Why a wallet address on the page is not enough",
      text: [
        "It works for donations. For a shop it breaks quickly: every customer sends to the same address, so you can’t tell which order a transfer is for, and nobody checks the amount. One customer sends $149 minus an exchange fee, another pays twice, a third pays a week later. You open the block explorer and sort it out by hand.",
        "A gateway gives every payment its own address and a timer, watches the network and tells your site when the order is paid.",
      ],
    },
    {
      title: "What “no KYC” means here",
      text: [
        "With a payment processor, the processor checks you: it can ask for documents, hold a payment or close the account. With a gateway on your own server there is nobody in between: no account, no balance held for you, no checks by a middleman.",
        "Your own duties stay yours: taxes and the law of your country. If you don’t want money from risky addresses, SudoPay can check each sender through Didit with your API key and hold risky payments until you decide. It is off by default.",
      ],
    },
    {
      title: "Step by step with SudoPay",
      steps: [
        "Get a Linux server with 1 vCPU and 2 GB RAM, and point a subdomain like pay.example.com to it.",
        html`Run ${a("#try", "the install command")} on it as root. It installs Docker if it’s missing, downloads SudoPay and gets an HTTPS certificate.`,
        "Open the domain, enter the install code the command printed and follow the wizard: a login, the networks (USDT on TRON, on BNB Chain, or both) and the addresses of your wallet. It never asks for your seed phrase.",
        "Put a little TRX and BNB on the gas wallet: Wallet → Top up shows its address. It pays for sending each payment on to your wallet.",
        html`Connect your site: <a href="${CONNECT}">the WooCommerce plugin, the WHMCS module</a>, a payment link made in the admin, or one API call that returns a checkout page.`,
        "Try it with free test coins first: turn on test networks in the wizard. Then pay yourself a couple of dollars and see them arrive in your wallet.",
      ],
    },
    {
      title: "TRC20 or BEP20",
      text: [
        "USDT on TRON (TRC20) and USDT on BNB Chain (BEP20) are the same dollar on two networks. Offer both: the customer pays from whichever network their exchange or wallet uses. Each payment address works only for the network written above it.",
        "The customer pays the network fee for their transfer. You pay gas once more when the server sends the money on to your wallet:",
      ],
      table: {
        head: ["Network", "Sending one payment on", "Gas to keep"],
        rows: [
          ["TRON (TRC20)", "About 7.5 TRX, or about 3 TRX with rented energy", "TRX on the gas wallet"],
          ["BNB Chain (BEP20)", "Less than $0.01", "0.01 BNB lasts for months"],
        ],
      },
      note: "You can add this cost to the customer’s invoice as a network fee: Settings → Payment rules.",
    },
    {
      title: "No server? We host it",
      text: [
        `The same program, run by us. ${HOSTED} Sign-up takes an email.`,
        html`On our hosting the server is ours: USDT passes through your shop’s receiving wallet on our server before it is sent on to yours. More about running it yourself: ${a(SELF, "self-hosted crypto payment gateway")}.`,
      ],
    },
  ],
  sources: [
    ["NOWPayments fees", "https://nowpayments.io/help/about-nowpayments/about/what-are-your-fees"],
    ["NOWPayments KYC", "https://nowpayments.io/help/security/kyc-aml/kyc-aml-procedure"],
    ["NOWPayments custody by default", "https://nowpayments.io/blog/getting-started-with-custody-balances-on-nowpayments"],
    ["Cryptomus fees", "https://cryptomus.com/fees/payment"],
    ["Cryptomus KYC", "https://cryptomus.com/faq/do-i-have-to-go-through-kyc"],
    ["Cryptomus automatic withdrawal", "https://cryptomus.com/faq/how-does-the-auto-withdrawal-feature-work"],
  ],
};

const cryptomus: Compare = {
  path: CRYPTOMUS,
  link: "vs Cryptomus",
  tab: "Cryptomus and Heleket alternative after the sanctions",
  text: "Cryptomus and Heleket are under UK and EU sanctions. SudoPay is an open-source gateway for USDT, BTC and LTC on your own server: no account, no KYC, 0% fee.",
  h1: "A Cryptomus and Heleket alternative",
  lead: "In October 2026 the UK sanctioned the company behind Cryptomus and Heleket, and in December the EU followed. If you took payments through them, you need another way to get paid. SudoPay is open-source software you run on your own server: the money goes to your wallet, and no company stands in between.",
  table: {
    head: ["", "SudoPay", "Cryptomus", "Heleket"],
    rows: [
      ["What it is", "An open-source program (MIT) on your server, or on our hosting", "A managed service with closed code", "A managed service with closed code, listed by the UK under the same company as Cryptomus"],
      ["Sanctions", "None", "UK since October 8, 2026; EU from December 18, 2026", "UK since October 8, 2026; EU from December 18, 2026"],
      ["Fee", `0% on your own server; $${month} a month on our hosting`, "2% for new users, down to 0.4% by agreement", "From 0.4%, depending on the plan and volume"],
      ["KYC", "None on your own server; an email on our hosting", "Mandatory for all users", "Not stated on its site"],
      ["Where the money waits", "Nowhere: Bitcoin and Litecoin go straight to your wallet, USDT is sent on right after the payment", "Your balance at Cryptomus; automatic withdrawal to your address can be turned on", "Your Heleket balance, then withdrawn to your wallet"],
      ["Code", "Open, MIT", "Closed", "Closed"],
    ],
  },
  parts: [
    {
      title: "What happened",
      text: [
        "On October 8, 2026 the UK designated Xeltox Enterprises Ltd under its Russia sanctions, with Cryptomus and Heleket listed as its names. The measures include an asset freeze, and UK banks may not process payments to, from or via the company.",
        "On December 17, 2026 the EU adopted its 22nd sanctions package. Council Regulation (EU) 2026/2846 adds Cryptomus and Heleket to the list of crypto and payment services that no one in the EU may do business with, from December 18.",
        "In November the heleket.com domain was put on hold by its registrar, and in December Heleket started to rename itself Enigmoss, as Krebs on Security reported.",
        "This page is not legal advice. If your business is in the UK or the EU, ask a lawyer what to do with money still held there.",
      ],
    },
    {
      title: "Moving to SudoPay",
      steps: [
        html`Pick where it runs: ${a("#try", "your own server")} for free, or our hosting.`,
        "In the setup wizard, paste the addresses of your wallet: for USDT on TRON and BNB Chain, and a public key (xpub) for Bitcoin and Litecoin. It never asks for your seed phrase.",
        html`Swap the plugin: turn off the Cryptomus or Heleket gateway and turn on ${a(CONNECT, "the SudoPay plugin for WooCommerce or the module for WHMCS")}.`,
        html`Used their API? Create an invoice with ${a(API, "POST /v1/invoices")} (amount, currency, order_id) and send the customer to <code>checkout_url</code>. When the money arrives, SudoPay calls your webhook with <code>invoice.paid</code>, signed with HMAC-SHA256.`,
        "Try it with free test coins first, then pay yourself a couple of dollars and see them arrive in your wallet.",
      ],
    },
    {
      title: "What changes for you",
      list: [
        "No balance to withdraw: nothing is held for you, so there is nothing to freeze.",
        "Fewer coins: USDT on TRON and BNB Chain, Bitcoin and Litecoin. No conversion, no payouts, no fiat: you get the coin the customer paid with.",
        "No percentage. On your own server it is free; you pay the network gas to forward USDT, less than $0.01 on BNB Chain and about 7.5 TRX on TRON.",
        "On your own server the legal duties are yours, as with any software you run. On our hosting we don’t serve people and companies under sanctions.",
      ],
    },
    {
      title: "No server? We host it",
      text: [
        `The same program, run by us. ${HOSTED} Sign-up takes an email.`,
        html`On our hosting the server is ours: USDT passes through your shop’s receiving wallet on our server before it is sent on to yours. More about running it yourself: ${a(SELF, "self-hosted crypto payment gateway")}.`,
      ],
    },
  ],
  sources: [
    ["UK sanctions notice, October 8, 2026", "https://assets.publishing.service.gov.uk/media/6ac767c6e8ef5609e7c93369/Sanctions_Notice__Russia__8_October_2026.pdf"],
    ["Council Regulation (EU) 2026/2846, Annex XLV", "https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=OJ:L_202602846"],
    ["EU 22nd package, Council press release", "https://www.consilium.europa.eu/en/press/press-releases/2026/12/17/22nd-package-of-sanctions-eu-extends-sanctions-for-three-more-years-and-cuts-off-russia-s-financial-networks-revenue-streams-and-access-to-the-eu/"],
    ["Krebs on Security", "https://krebsonsecurity.com/2026/12/sanctioned-exchange-cryptomus-rebrands-embraces-botnet-model/"],
    ["Cryptomus fees", "https://cryptomus.com/fees/payment"],
    ["Cryptomus KYC", "https://cryptomus.com/faq/do-i-have-to-go-through-kyc"],
    ["Cryptomus automatic withdrawal", "https://cryptomus.com/faq/how-does-the-auto-withdrawal-feature-work"],
    ["Heleket", "https://heleket.hk/"],
  ],
};

export const en: CompareSet = {
  ui: {
    tryFree: "Try it free",
    demo: "See the live demo",
    glance: "At a glance",
    tryIt: "Try it",
    ownTitle: "On your server",
    ownText: "Free, for good. On a Linux server, as root:",
    ownMore: "Or with Docker on your own computer: the README has both.",
    install: "How to install",
    hosted: "On our hosting",
    look: (demo, code) => html`Look first: <a href="${demo}">the live demo</a> takes test coins, with no sign-up. The code is <a href="${code}">on GitHub</a>.`,
    next: "Read next",
    checked: (date) => `Checked on ${date}. Sources:`,
  },
  pages: [usdt, self, btcpay, nowpayments, cryptomus],
};
