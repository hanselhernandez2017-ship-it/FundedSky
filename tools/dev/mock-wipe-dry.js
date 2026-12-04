#!/usr/bin/env node
// Dry run of MOCK_DATA=wipe (server/mock.js): does the whole wipe inside one transaction, prints what it would delete and change
// (rows per table, real referrals cleared, real orders whose mock-affiliate commission is voided, competitions re-ranked, flags for
// the owner) and rolls everything back. Nothing is written.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node tools/dev/mock-wipe-dry.js [--json]
//
// Local databases only (a copy or a restored production dump). On Railway, MOCK_DATA=wipe-dry does the same at boot.
'use strict';
const where = require('./local-db').check(process.env.DATABASE_URL);
if (!where.ok) { console.error(`mock-wipe-dry: refusing (${where.why}). Set DATABASE_URL to a local database.`); process.exit(2); }
const mock = require('../../server/mock');
const db = require('../../server/db');
(async () => {
  const json = process.argv.includes('--json');
  const R = await mock.wipe({ dry: true, log: json ? () => {} : console.log });
  if (json) console.log(JSON.stringify(R, null, 2));
})().then(() => db.pool.end(), (e) => { console.error('mock-wipe-dry: the wipe would FAIL and roll back:', e.message); db.pool.end().finally(() => process.exit(1)); });
