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
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;
