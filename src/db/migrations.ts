/**
 * Schema migrations. Append only: never edit a migration that has shipped.
 * The schema version is stored in SQLite's `user_version` pragma.
 */
export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "system",
    sql: `
      CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT;

      CREATE TABLE owner (
        id            INTEGER PRIMARY KEY CHECK (id = 1),
        username      TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        totp_secret   TEXT,
        created_at    INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE sessions (
        id           TEXT PRIMARY KEY, -- sha256 of the cookie token
        created_at   INTEGER NOT NULL,
        expires_at   INTEGER NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 2,
    name: "invoices",
    sql: `
      CREATE TABLE invoices (
        id                  TEXT PRIMARY KEY,
        status              TEXT NOT NULL,
        amount_cents        INTEGER NOT NULL CHECK (amount_cents > 0),
        order_id            TEXT,
        description         TEXT,
        metadata            TEXT,            -- JSON object
        networks            TEXT NOT NULL,   -- JSON array of allowed networks
        success_url         TEXT,
        cancel_url          TEXT,
        created_at          INTEGER NOT NULL,
        expires_at          INTEGER NOT NULL,
        late_until          INTEGER NOT NULL,
        paid_at             INTEGER,
        late                INTEGER NOT NULL DEFAULT 0,
        received_cents      INTEGER NOT NULL DEFAULT 0,
        updated_at          INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX invoices_status ON invoices(status);
      CREATE INDEX invoices_order ON invoices(order_id);
      CREATE INDEX invoices_created ON invoices(created_at);

      -- One row per network the customer selected (at most one per network).
      CREATE TABLE invoice_addresses (
        invoice_id        TEXT NOT NULL REFERENCES invoices(id),
        network           TEXT NOT NULL,
        address           TEXT NOT NULL,
        derivation_index  INTEGER NOT NULL,
        rate              TEXT NOT NULL,   -- USD per coin, locked for the timer
        network_fee_cents INTEGER NOT NULL,
        total_cents       INTEGER NOT NULL, -- amount + network fee
        amount_due        TEXT NOT NULL,    -- in coin base units
        created_at        INTEGER NOT NULL,
        PRIMARY KEY (invoice_id, network)
      ) STRICT;
      CREATE UNIQUE INDEX invoice_addresses_address ON invoice_addresses(network, address);

      CREATE TABLE payments (
        id            TEXT PRIMARY KEY,  -- network:tx_hash:output_index
        invoice_id    TEXT REFERENCES invoices(id),
        network       TEXT NOT NULL,
        address       TEXT NOT NULL,
        tx_hash       TEXT NOT NULL,
        output_index  INTEGER NOT NULL,
        amount        TEXT NOT NULL,     -- coin base units
        usd_cents     INTEGER NOT NULL,  -- valued at the locked or arrival rate
        status        TEXT NOT NULL,     -- detected | confirmed | dropped
        seen_at       INTEGER NOT NULL,  -- chain time (mempool or block)
        block_height  INTEGER,
        confirmations INTEGER NOT NULL DEFAULT 0,
        confirmed_at  INTEGER,
        created_at    INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX payments_invoice ON payments(invoice_id);

      CREATE TABLE idempotency_keys (
        key           TEXT PRIMARY KEY,
        request_hash  TEXT NOT NULL,
        status_code   INTEGER NOT NULL,
        response      TEXT NOT NULL,
        created_at    INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE webhook_events (
        id              TEXT PRIMARY KEY,
        invoice_id      TEXT,
        type            TEXT NOT NULL,
        payload         TEXT NOT NULL,     -- JSON, without signature
        status          TEXT NOT NULL,     -- pending | delivered | failed
        attempts        INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL,
        last_status     INTEGER,
        last_error      TEXT,
        delivered_at    INTEGER,
        created_at      INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX webhook_events_pending ON webhook_events(status, next_attempt_at);

      CREATE TABLE rates (
        asset      TEXT PRIMARY KEY,   -- BTC, LTC, TRX, BNB
        usd        TEXT NOT NULL,      -- decimal string
        sources    TEXT NOT NULL,      -- JSON: { exchange: price }
        updated_at INTEGER NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 3,
    name: "chain",
    sql: `
      -- How far each network has been read. Mode = mainnet | testnet, so switching the
      -- testnet toggle never mixes block numbers of two chains.
      CREATE TABLE chain_cursors (
        network    TEXT NOT NULL,
        mode       TEXT NOT NULL,
        block      INTEGER NOT NULL,  -- last finalized block fully processed
        block_time INTEGER NOT NULL,  -- its chain time, ms
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (network, mode)
      ) STRICT;

      -- Next derivation index per key family (tron, evm). Only moves forward.
      CREATE TABLE key_counters (
        family     TEXT PRIMARY KEY,
        next_index INTEGER NOT NULL
      ) STRICT;

      -- USDT collection from receiving addresses to the merchant's address. Every step is
      -- recorded before it is sent: signed bytes are kept and re-broadcast as they are.
      CREATE TABLE sweeps (
        id               TEXT PRIMARY KEY,
        network          TEXT NOT NULL,
        address          TEXT NOT NULL,
        derivation_index INTEGER NOT NULL,
        destination      TEXT NOT NULL,
        amount           TEXT NOT NULL,   -- token base units
        status           TEXT NOT NULL,   -- gas | transfer | done | skipped | review
        gas_tx           TEXT,
        gas_raw          TEXT,
        transfer_tx      TEXT,
        transfer_raw     TEXT,
        expires_at       INTEGER,         -- TRON: when the stored tx can no longer be included
        gas_spent        TEXT,            -- in the gas coin, decimal string
        error            TEXT,
        created_at       INTEGER NOT NULL,
        updated_at       INTEGER NOT NULL,
        finished_at      INTEGER
      ) STRICT;
      CREATE INDEX sweeps_open ON sweeps(network, status);

      ALTER TABLE payments ADD COLUMN from_address TEXT;
      ALTER TABLE payments ADD COLUMN aml TEXT;  -- off | NULL (waiting) | clear | hit | error
      ALTER TABLE invoices ADD COLUMN refund_tx TEXT;

      CREATE TABLE aml_checks (
        address    TEXT PRIMARY KEY,
        result     TEXT NOT NULL,   -- JSON from the screening provider
        checked_at INTEGER NOT NULL
      ) STRICT;
      ALTER TABLE invoices ADD COLUMN accepted_manually INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX payments_status ON payments(network, status);
    `,
  },
  {
    version: 4,
    name: "energy rental, bitcoin",
    sql: `
      -- TRON: rent | order:<id>:<ms> | got:<id> | burn (NULL: not decided yet)
      ALTER TABLE sweeps ADD COLUMN energy_order TEXT;
      ALTER TABLE sweeps ADD COLUMN energy_sun TEXT;  -- what the rental cost, SUN
      -- BTC/LTC: hash of the cursor block, to notice a reorganized chain
      ALTER TABLE chain_cursors ADD COLUMN block_hash TEXT;
    `,
  },
  {
    version: 5,
    name: "payment links, deposit addresses",
    sql: `
      CREATE TABLE links (
        id           TEXT PRIMARY KEY,
        slug         TEXT NOT NULL UNIQUE,
        title        TEXT NOT NULL,
        amount_cents INTEGER,            -- NULL: the customer types the amount
        success_url  TEXT,
        active       INTEGER NOT NULL DEFAULT 1,
        created_at   INTEGER NOT NULL
      ) STRICT;
      ALTER TABLE invoices ADD COLUMN link_id TEXT;
      CREATE INDEX invoices_link ON invoices(link_id);

      -- A customer's permanent address, one per network. family = key family (tron, evm, or the
      -- merchant's xpub): after the xpub is replaced the customer gets an address of the new wallet.
      CREATE TABLE deposit_addresses (
        id               TEXT PRIMARY KEY,
        customer_id      TEXT NOT NULL,
        network          TEXT NOT NULL,
        family           TEXT NOT NULL,
        address          TEXT NOT NULL,
        derivation_index INTEGER NOT NULL,
        created_at       INTEGER NOT NULL,
        UNIQUE (customer_id, network, family)
      ) STRICT;
      CREATE UNIQUE INDEX deposit_addresses_address ON deposit_addresses(network, address);

      ALTER TABLE payments ADD COLUMN deposit_id TEXT REFERENCES deposit_addresses(id);
      ALTER TABLE payments ADD COLUMN fee_cents INTEGER;      -- deposits: network fee taken from the credit
      ALTER TABLE payments ADD COLUMN credited_cents INTEGER; -- deposits: what the customer was credited
      ALTER TABLE payments ADD COLUMN settled_at INTEGER;     -- deposit credited / "no invoice" notice sent
      ALTER TABLE payments ADD COLUMN handled_at INTEGER;     -- the merchant dealt with it by hand
      CREATE INDEX payments_deposit ON payments(deposit_id);

      -- Every address this server ever gave out.
      CREATE VIEW receiving_addresses AS
        SELECT network, address, derivation_index, invoice_id, NULL AS deposit_id FROM invoice_addresses
        UNION ALL
        SELECT network, address, derivation_index, NULL, id FROM deposit_addresses;
    `,
  },
  {
    version: 6,
    name: "test payments apart from real ones",
    sql: `
      ALTER TABLE payments ADD COLUMN testnet INTEGER NOT NULL DEFAULT 0;
      UPDATE payments SET testnet = 1 WHERE (SELECT value FROM settings WHERE key = 'testnet') = 'true';
    `,
  },
  {
    version: 7,
    name: "prices in other currencies",
    sql: `
      -- The price as the shop set it, when it isn't in USD. amount_cents stays the USD value.
      ALTER TABLE invoices ADD COLUMN price TEXT;
      ALTER TABLE invoices ADD COLUMN currency TEXT;
      ALTER TABLE invoices ADD COLUMN price_rate TEXT; -- USD for one unit, fixed when the invoice was made
      -- A link's price is converted for each customer. currency without a price: the customer types it.
      ALTER TABLE links ADD COLUMN price TEXT;
      ALTER TABLE links ADD COLUMN currency TEXT;
    `,
  },
  {
    version: 8,
    name: "test invoices and addresses apart from real ones",
    sql: `
      -- The mode it was made in, for good: test coins never pay a real invoice.
      ALTER TABLE invoices ADD COLUMN testnet INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE deposit_addresses ADD COLUMN testnet INTEGER NOT NULL DEFAULT 0;

      -- Invoices that test coins alone have closed.
      UPDATE invoices SET testnet = 1 WHERE status IN ('paid', 'underpaid', 'review', 'refunded')
        AND EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id = invoices.id AND p.status != 'dropped' AND p.testnet = 1)
        AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id = invoices.id AND p.status != 'dropped' AND p.testnet = 0);

      -- In test mode now: what was made since the real networks were last read is a test, too.
      UPDATE invoices SET testnet = 1 WHERE (SELECT value FROM settings WHERE key = 'testnet') = 'true'
        AND created_at > COALESCE((SELECT MAX(updated_at) FROM chain_cursors WHERE mode = 'mainnet'), 0)
        AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id = invoices.id AND p.status != 'dropped' AND p.testnet = 0);
      UPDATE deposit_addresses SET testnet = 1, family = CASE WHEN family IN ('tron', 'evm') THEN family || ':testnet' ELSE family END
        WHERE (SELECT value FROM settings WHERE key = 'testnet') = 'true'
        AND created_at > COALESCE((SELECT MAX(updated_at) FROM chain_cursors WHERE mode = 'mainnet'), 0)
        AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.deposit_id = deposit_addresses.id AND p.status != 'dropped' AND p.testnet = 0);

      -- Collections look an address up here; with thousands of addresses that took seconds.
      CREATE INDEX payments_address ON payments(network, address);
      CREATE INDEX sweeps_address ON sweeps(network, address);

      -- A collection belongs to one mode as well: the one of the last payment before it.
      ALTER TABLE sweeps ADD COLUMN testnet INTEGER NOT NULL DEFAULT 0;
      UPDATE sweeps SET testnet = COALESCE((SELECT p.testnet FROM payments p WHERE p.network = sweeps.network AND p.address = sweeps.address
        AND p.status != 'dropped' AND p.created_at <= sweeps.created_at ORDER BY p.created_at DESC LIMIT 1), 0);
    `,
  },
  {
    version: 9,
    name: "events of an invoice",
    sql: `
      -- Each event looks up the others of its invoice; without this it read every waiting event, or all of them.
      CREATE INDEX webhook_events_invoice ON webhook_events(invoice_id, type);
    `,
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;
