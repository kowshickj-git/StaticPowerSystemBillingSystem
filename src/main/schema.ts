import type { Db } from './db';

/** Who or what an entry is for: the name on it, or its expense heads, or its narration. */
export const aboutSql = (v: string): string => `COALESCE(NULLIF(${v}.partyName, ''),
  (SELECT GROUP_CONCAT(name, ', ') FROM (SELECT DISTINCT l.name FROM voucherItems i JOIN ledgers l ON l.id = i.ledgerId WHERE i.voucherId = ${v}.id)), ${v}.narration)`;

/**
 * Each entry upgrades the database by one version. Never change an entry that has
 * shipped; add a new one at the end.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE ledgers (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(trim(name)) > 0),
    grp TEXT NOT NULL,
    code TEXT UNIQUE,
    opening INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    notes TEXT NOT NULL DEFAULT '',
    accountName TEXT NOT NULL DEFAULT '',
    bankName TEXT NOT NULL DEFAULT '',
    accountNo TEXT NOT NULL DEFAULT '',
    ifsc TEXT NOT NULL DEFAULT '',
    branch TEXT NOT NULL DEFAULT '',
    upiId TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE parties (
    id INTEGER PRIMARY KEY,
    ledgerId INTEGER NOT NULL UNIQUE REFERENCES ledgers(id),
    kind TEXT NOT NULL CHECK (kind IN ('customer', 'supplier', 'both')),
    contact TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    regType TEXT NOT NULL DEFAULT 'unregistered',
    gstin TEXT NOT NULL DEFAULT '',
    pan TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    city TEXT NOT NULL DEFAULT '',
    pincode TEXT NOT NULL DEFAULT '',
    stateCode TEXT NOT NULL DEFAULT '',
    creditDays INTEGER,
    creditLimit INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    shipping TEXT NOT NULL DEFAULT '[]'
  );

  CREATE TABLE items (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(trim(name)) > 0),
    sku TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'goods' CHECK (kind IN ('goods', 'service')),
    hsn TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL DEFAULT 'nos',
    saleRate REAL NOT NULL DEFAULT 0,
    purchaseRate REAL NOT NULL DEFAULT 0,
    gstRate REAL NOT NULL DEFAULT 18,
    details TEXT NOT NULL DEFAULT '',
    trackStock INTEGER NOT NULL DEFAULT 1,
    openingQty REAL NOT NULL DEFAULT 0,
    openingRate REAL NOT NULL DEFAULT 0,
    reorderLevel REAL NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE templates (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    layout TEXT NOT NULL,
    config TEXT NOT NULL,
    isDefault INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE vouchers (
    id INTEGER PRIMARY KEY,
    type TEXT NOT NULL,
    number TEXT NOT NULL COLLATE NOCASE,
    seq INTEGER,
    fy TEXT NOT NULL,
    date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    dueDate TEXT,
    partyId INTEGER REFERENCES parties(id),
    partyName TEXT NOT NULL DEFAULT '',
    gstin TEXT NOT NULL DEFAULT '',
    pos TEXT NOT NULL DEFAULT '',
    supplyType TEXT NOT NULL DEFAULT 'regular',
    taxMode TEXT NOT NULL DEFAULT 'none',
    reverseCharge INTEGER NOT NULL DEFAULT 0,
    itc INTEGER NOT NULL DEFAULT 1,
    affectsStock INTEGER NOT NULL DEFAULT 0,
    refNo TEXT NOT NULL DEFAULT '',
    refDate TEXT,
    againstId INTEGER REFERENCES vouchers(id) ON DELETE SET NULL,
    sourceId INTEGER REFERENCES vouchers(id) ON DELETE SET NULL,
    accountId INTEGER REFERENCES ledgers(id),
    ledgerId INTEGER REFERENCES ledgers(id),
    mode TEXT NOT NULL DEFAULT '',
    amount INTEGER NOT NULL DEFAULT 0,
    tds INTEGER NOT NULL DEFAULT 0,
    discount INTEGER NOT NULL DEFAULT 0,
    subtotal INTEGER NOT NULL DEFAULT 0,
    docDiscount INTEGER NOT NULL DEFAULT 0,
    taxable INTEGER NOT NULL DEFAULT 0,
    cgst INTEGER NOT NULL DEFAULT 0,
    sgst INTEGER NOT NULL DEFAULT 0,
    igst INTEGER NOT NULL DEFAULT 0,
    roundOff INTEGER NOT NULL DEFAULT 0,
    roundOffOn INTEGER NOT NULL DEFAULT 1,
    total INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
    cancelReason TEXT NOT NULL DEFAULT '',
    narration TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    terms TEXT NOT NULL DEFAULT '',
    billTo TEXT,
    shipTo TEXT,
    refs TEXT NOT NULL DEFAULT '[]',
    templateId INTEGER REFERENCES templates(id) ON DELETE SET NULL,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );
  CREATE UNIQUE INDEX uxVoucherNumber ON vouchers(type, fy, number);
  CREATE INDEX ixVoucherDate ON vouchers(type, date);
  CREATE INDEX ixVoucherParty ON vouchers(partyId, date);
  CREATE INDEX ixVoucherSource ON vouchers(sourceId);
  CREATE INDEX ixVoucherAgainst ON vouchers(againstId);

  CREATE TABLE voucherItems (
    id INTEGER PRIMARY KEY,
    voucherId INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    itemId INTEGER REFERENCES items(id),
    ledgerId INTEGER REFERENCES ledgers(id),
    name TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'goods',
    hsn TEXT NOT NULL DEFAULT '',
    qty REAL NOT NULL,
    unit TEXT NOT NULL DEFAULT '',
    rate REAL NOT NULL,
    discountPct REAL NOT NULL DEFAULT 0,
    gstRate REAL NOT NULL DEFAULT 0,
    amount INTEGER NOT NULL DEFAULT 0,
    taxable INTEGER NOT NULL DEFAULT 0,
    cgst INTEGER NOT NULL DEFAULT 0,
    sgst INTEGER NOT NULL DEFAULT 0,
    igst INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX ixItemVoucher ON voucherItems(voucherId);
  CREATE INDEX ixItemItem ON voucherItems(itemId);
  CREATE INDEX ixItemLedger ON voucherItems(ledgerId);

  -- The accounts. Each row is one debit (+) or credit (-), in paise.
  CREATE TABLE entries (
    id INTEGER PRIMARY KEY,
    voucherId INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
    ledgerId INTEGER NOT NULL REFERENCES ledgers(id),
    amount INTEGER NOT NULL CHECK (amount <> 0),
    note TEXT NOT NULL DEFAULT '',
    clearedOn TEXT
  );
  CREATE INDEX ixEntryVoucher ON entries(voucherId);
  CREATE INDEX ixEntryLedger ON entries(ledgerId);

  -- Which receipt or payment settles which bill. againstId NULL = the party's opening balance.
  CREATE TABLE allocations (
    id INTEGER PRIMARY KEY,
    voucherId INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
    againstId INTEGER REFERENCES vouchers(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL CHECK (amount > 0)
  );
  CREATE INDEX ixAllocVoucher ON allocations(voucherId);
  CREATE INDEX ixAllocAgainst ON allocations(againstId);

  CREATE TABLE attachments (
    id INTEGER PRIMARY KEY,
    voucherId INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    stored TEXT NOT NULL UNIQUE,
    mime TEXT NOT NULL DEFAULT '',
    size INTEGER NOT NULL DEFAULT 0,
    addedAt TEXT NOT NULL
  );
  CREATE INDEX ixAttachVoucher ON attachments(voucherId);

  -- Stock values typed in by hand, for people who do not track stock item by item.
  CREATE TABLE stockValues (
    date TEXT PRIMARY KEY,
    value INTEGER NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE auditLog (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    action TEXT NOT NULL,
    entity TEXT NOT NULL,
    entityId INTEGER,
    label TEXT NOT NULL,
    changes TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX ixAuditEntity ON auditLog(entity, entityId);

  -- The edit log is permanent: the database itself refuses to change or delete history.
  CREATE TRIGGER auditNoUpdate BEFORE UPDATE ON auditLog BEGIN SELECT RAISE(ABORT, 'The edit log cannot be changed'); END;
  CREATE TRIGGER auditNoDelete BEFORE DELETE ON auditLog BEGIN SELECT RAISE(ABORT, 'The edit log cannot be deleted'); END;

  -- Every account report reads from this view, so cancelled vouchers can never be counted.
  CREATE VIEW posted AS
    SELECT e.id, e.voucherId, e.ledgerId, e.amount, e.note, e.clearedOn,
           v.type, v.number, v.date, v.fy, v.partyId, v.partyName, v.refNo, v.mode, v.narration,
           ${aboutSql('v')} AS about
    FROM entries e JOIN vouchers v ON v.id = e.voucherId
    WHERE v.status = 'active';

  CREATE VIEW activeAllocations AS
    SELECT a.id, a.voucherId, a.againstId, a.amount, v.date, v.partyId, v.type
    FROM allocations a JOIN vouchers v ON v.id = a.voucherId
    WHERE v.status = 'active';
  `,

  // Version 2 (1.2.0): e-Way bills.
  `
  CREATE TABLE ewayBills (
    voucherId INTEGER PRIMARY KEY REFERENCES vouchers(id) ON DELETE CASCADE,
    details TEXT NOT NULL DEFAULT '',
    fileAt TEXT,
    file TEXT NOT NULL DEFAULT '',
    stamp TEXT NOT NULL DEFAULT '',
    number TEXT NOT NULL DEFAULT '',
    madeOn TEXT,
    validTo TEXT,
    skip TEXT NOT NULL DEFAULT '',
    updatedAt TEXT NOT NULL
  );
  CREATE UNIQUE INDEX uxEwayNumber ON ewayBills(number) WHERE number <> '';
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export function schemaVersion(db: Db): number {
  return db.value<number>('PRAGMA user_version');
}

export function migrate(db: Db): void {
  const from = schemaVersion(db);
  if (from > SCHEMA_VERSION) {
    throw new Error('These books were saved by a newer version of the software. Please install the latest version.');
  }
  for (let v = from; v < SCHEMA_VERSION; v++) {
    db.tx(() => {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
}
