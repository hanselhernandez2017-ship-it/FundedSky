// Integration flows: identity (Sumsub), tax forms (Track1099), payouts (Rise), and their webhooks.
const crypto = require('crypto');
const db = require('./db');
const core = require('./core');
const I = require('./integrations');
const { bad, clean } = require('./util');
const pay = require('./payments');
// What a trader is told when an identity check is rejected and nobody wrote them a reason: neutral, never a cause we did not check
const KYC_NO_LINE = "We couldn't verify your identity with the details provided. Please check them and try again, or contact support.";

// ---------- Sumsub ----------
async function sumsubToken(user) {
  const c = await I.cfg('sumsub'); if (!c) bad('Identity checks are not switched on yet. Use the form instead.');
  const j = await I.sumsub(c, 'POST', '/resources/accessTokens/sdk', { userId: 'fs-' + user.id, levelName: c.levelName, ttlInSecs: 1800, applicantIdentifiers: { email: user.email } });
  if (user.kyc_status === 'none' || user.kyc_status === 'rejected') await db.q("UPDATE users SET kyc_status='submitted', kyc_ref='fs-' || id WHERE id=$1", [user.id]);
  return { token: j.token, level: c.levelName };
}
async function sumsubHook(req, res) {
  const c = await I.cfg('sumsub'); if (!c) return res.status(400).send('not configured');
  // Only SHA-256 or SHA-512 (the sender cannot pick the weak SHA-1), compared in constant time
  const raw = req.body; const alg = String(req.headers['x-payload-digest-alg'] || 'HMAC_SHA256_HEX');
  const h = alg === 'HMAC_SHA512_HEX' ? 'sha512' : alg === 'HMAC_SHA256_HEX' ? 'sha256' : null;
  const got = String(req.headers['x-payload-digest'] || '').toLowerCase(); const exp = h && c.webhookSecret ? crypto.createHmac(h, c.webhookSecret).update(raw).digest('hex') : '';
  if (!exp || got.length !== exp.length || !/^[a-f0-9]+$/.test(got) || !crypto.timingSafeEqual(Buffer.from(exp, 'hex'), Buffer.from(got, 'hex'))) { await pay.hookLog('sumsub', 'bad signature', false, ''); return res.status(400).send('bad signature'); }
  const ev = JSON.parse(raw.toString('utf8'));
  // An old signed event sent again (a replay) must not change anyone's identity status: the same event is handled once, and events
  // older than 7 days are ignored (Sumsub's createdAtMs, "2026-11-29 13:23:19.111" in UTC)
  { const at = Date.parse(String(ev.createdAtMs || ev.createdAt || '').replace(' ', 'T') + (/Z|[+-]\d\d:?\d\d$/.test(String(ev.createdAtMs || ev.createdAt || '')) ? '' : 'Z'));
    if (Number.isFinite(at) && Date.now() - at > 7 * 864e5) { await pay.hookLog('sumsub', 'old event ignored', false, ev.type || ''); return res.json({ ok: true, ignored: 'old' }); }
    const dg = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
    const dup = await db.tx(async (t) => { await t.q("INSERT INTO kv(k,v) VALUES('hooks.seen.sumsub','[]'::jsonb) ON CONFLICT (k) DO NOTHING"); const r = await t.one("SELECT v FROM kv WHERE k='hooks.seen.sumsub' FOR UPDATE"); const list = Array.isArray(r && r.v) ? r.v : [];
      if (list.includes(dg)) return true; await t.q("UPDATE kv SET v=$1, updated_at=now() WHERE k='hooks.seen.sumsub'", [JSON.stringify([dg].concat(list).slice(0, 1000))]); return false; });
    if (dup) { await pay.hookLog('sumsub', 'repeat ignored', true, ev.type || ''); return res.json({ ok: true, ignored: 'repeat' }); }
    // The event is marked seen before it is handled (so two deliveries at once are handled once). If handling fails, the mark is
    // taken back and Sumsub gets a 500, so its retry is handled instead of being dropped as a repeat.
    try { await sumsubHandle(ev); }
    catch (e) {
      await db.q("UPDATE kv SET v = COALESCE((SELECT jsonb_agg(x ORDER BY i) FROM jsonb_array_elements(v) WITH ORDINALITY AS e(x, i) WHERE x <> to_jsonb($1::text)), '[]'::jsonb), updated_at=now() WHERE k='hooks.seen.sumsub'", [dg]).catch((e2) => console.error('sumsub unmark', e2.message));
      console.error('sumsub hook', ev.type, e && e.message); await pay.hookLog('sumsub', ev.type, false, String((e && e.message) || e).slice(0, 300)); return res.status(500).json({ ok: false });
    } }
  await pay.hookLog('sumsub', ev.type, true, ev.externalUserId); res.json({ ok: true });
}
// What a verified Sumsub event changes (sumsubHook has checked the signature, its age and that it is new)
async function sumsubHandle(ev) {
  const uid = parseInt(String(ev.externalUserId || '').replace(/^fs-/, ''), 10);
  if (uid) {
    if (ev.type === 'applicantReviewed') {
      const ans = ev.reviewResult && ev.reviewResult.reviewAnswer;
      if (ans === 'GREEN') kycSync(uid).catch((e) => console.error('kyc details', uid, e.message));
      if (ans === 'GREEN') { await db.q("UPDATE users SET kyc_status='verified', kyc = kyc || $2 WHERE id=$1", [uid, JSON.stringify({ provider: 'Sumsub', applicantId: ev.applicantId, at: new Date().toISOString() })]); require('./mail').t('kycok', uid, { url: require('./auth').BASE() + '/app#payouts' }); await core.notify(null, uid, 'Identity verified', 'You can now receive payouts.', 'settings?tab=identity'); }
      if (ans === 'RED') { const final = ev.reviewResult.reviewRejectType === 'FINAL'; await db.q('UPDATE users SET kyc_status=$2 WHERE id=$1', [uid, final ? 'rejected' : 'none']); require('./mail').t(final ? 'kycno' : 'kycmore', uid, { reason: String(ev.reviewResult.moderationComment || KYC_NO_LINE).slice(0, 200), url: require('./auth').BASE() + '/app#settings?tab=identity' }); await core.notify(null, uid, final ? 'We could not verify your identity' : 'Your identity check needs another look', (ev.reviewResult.moderationComment || 'Open Settings, Identity to try again.').slice(0, 200), 'settings?tab=identity'); I.alert('kyc', `:x: Identity check failed for user ${uid} (${final ? 'final' : 'retry allowed'})`); }
      if (ans === 'GREEN' || ans === 'RED') { const wu = await db.one('SELECT tid, email, kyc_status FROM users WHERE id=$1', [uid]); if (wu) require('./integrations').outHooks('kyc', `Identity check ${wu.kyc_status}`, { user: { id: wu.tid, email: wu.email }, status: wu.kyc_status, provider: 'Sumsub', answer: ans, at: new Date().toISOString() }); }
    }
    if (ev.type === 'applicantPending' || ev.type === 'applicantCreated') await db.q("UPDATE users SET kyc_status='submitted' WHERE id=$1 AND kyc_status<>'verified'", [uid]);
  }
}

// ---------- Identity details from Sumsub ----------
// What Sumsub read from the ID (legal name, date of birth, country, document type, last 4 of the number) is copied onto the trader,
// in the same shape the manual form saves, so the back office checks (name matches, over 18, country) work for Sumsub checks too.
const ISO3 = Object.fromEntries('AFGAF AGOAO ALBAL ANDAD AREAE ARGAR ARMAM ATGAG AUSAU AUTAT AZEAZ BDIBI BELBE BENBJ BFABF BGDBD BGRBG BHRBH BHSBS BIHBA BLRBY BLZBZ BOLBO BRABR BRBBB BRNBN BTNBT BWABW CAFCF CANCA CHECH CHLCL CHNCN CIVCI CMRCM CODCD COGCG COLCO COMKM CPVCV CRICR CUBCU CYPCY CZECZ DEUDE DJIDJ DMADM DNKDK DOMDO DZADZ ECUEC EGYEG ERIER ESPES ESTEE ETHET FINFI FJIFJ FRAFR FSMFM GABGA GBRGB GEOGE GHAGH GINGN GMBGM GNBGW GNQGQ GRCGR GRDGD GTMGT GUYGY HKGHK HNDHN HRVHR HTIHT HUNHU IDNID INDIN IRLIE IRNIR IRQIQ ISLIS ISRIL ITAIT JAMJM JORJO JPNJP KAZKZ KENKE KGZKG KHMKH KIRKI KNAKN KORKR KWTKW LAOLA LBNLB LBRLR LBYLY LCALC LIELI LKALK LSOLS LTULT LUXLU LVALV MACMO MARMA MCOMC MDAMD MDGMG MDVMV MEXMX MHLMH MKDMK MLIML MLTMT MMRMM MNEME MNGMN MOZMZ MRTMR MUSMU MWIMW MYSMY NAMNA NERNE NGANG NICNI NLDNL NORNO NPLNP NRUNR NZLNZ OMNOM PAKPK PANPA PERPE PHLPH PLWPW PNGPG POLPL PRIPR PRKKP PRTPT PRYPY PSEPS QATQA ROURO RUSRU RWARW SAUSA SDNSD SENSN SGPSG SLBSB SLESL SLVSV SMRSM SOMSO SRBRS SSDSS STPST SURSR SVKSK SVNSI SWESE SWZSZ SYCSC SYRSY TCDTD TGOTG THATH TJKTJ TKMTM TLSTL TONTO TTOTT TUNTN TURTR TUVTV TWNTW TZATZ UGAUG UKRUA URYUY USAUS UZBUZ VATVA VCTVC VENVE VNMVN VUTVU WSMWS YEMYE ZAFZA ZMBZM ZWEZW XKXXK'.split(' ').map((x) => [x.slice(0, 3), x.slice(3)]));
const countryName = (c) => { c = String(c || '').toUpperCase(); const a2 = c.length === 3 ? ISO3[c] : c; const row = require('./phone').DIAL.find((x) => x[1] === a2); return row ? row[0] : ''; };
async function kycSync(uid) {
  const { c, id } = await applicantOf(uid);
  let j; try { j = await I.sumsub(c, 'GET', '/resources/applicants/' + id + '/one'); } catch (e) { bad(/permission|401|403|forbidden|unauthori/i.test(e.message) ? "Sumsub refused: the App Token can't read applicant data. Give it the permission View applicant's personal data." : 'Sumsub did not answer: ' + e.message, 502); }
  const fx = j.fixedInfo || {}; const inf = j.info || {}; const docs = [].concat(inf.idDocs || []).filter((d) => d && d.idDocType && !/SELFIE|UTILITY|BANK/.test(d.idDocType));
  const d0 = docs[0] || {}; const pick = (k) => inf[k] || fx[k] || d0[k] || '';
  const name = [pick('firstName'), pick('middleName'), pick('lastName')].map((x) => String(x).trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ');
  const dob = /^\d{4}-\d{2}-\d{2}$/.test(pick('dob')) ? pick('dob') : '';
  const country = countryName(pick('country') || d0.country);
  const num = String(d0.number || '').replace(/\s/g, '');
  const k = { provider: 'Sumsub', applicantId: id };
  if (name) k.name = name; if (dob) k.dob = dob; if (country) k.country = country; if (d0.idDocType) k.idType = DOC_NAME[d0.idDocType] || d0.idDocType; if (num) k.idLast4 = num.slice(-4);
  await db.q("UPDATE users SET kyc = COALESCE(kyc,'{}'::jsonb) || $2::jsonb WHERE id=$1", [uid, JSON.stringify(k)]);
  return { name: k.name || '', dob: k.dob || '', country: k.country || '', idType: k.idType || '', idLast4: k.idLast4 || '' };
}

// ---------- Identity documents in the back office ----------
// The photos a trader sent to Sumsub (ID front and back, selfie, proof of address), listed and opened from Back Office › Users ›
// Identity. Nothing is stored here: every list and every image is fetched from Sumsub when staff open it, and each look is logged.
const DOC_NAME = { PASSPORT: 'Passport', ID_CARD: 'ID Card', DRIVERS: 'Driver License', RESIDENCE_PERMIT: 'Residence Permit', SELFIE: 'Selfie', UTILITY_BILL: 'Utility Bill', BANK_STATEMENT: 'Bank Statement', PROFILE_IMAGE: 'Profile Photo', VIDEO_SELFIE: 'Video Selfie', OTHER: 'Other Document' };
async function applicantOf(uid) {
  const c = await I.cfg('sumsub'); if (!c) bad('Sumsub is not connected. Connect it in Settings › Integrations to see document photos.', 400);
  const u = await db.one('SELECT id, kyc FROM users WHERE id=$1', [uid]); if (!u) bad('Trader not found', 404);
  let id = u.kyc && u.kyc.applicantId; let insp = u.kyc && u.kyc.inspectionId;
  if (!id || !insp) {
    let j; try { j = await I.sumsub(c, 'GET', '/resources/applicants/-;externalUserId=' + encodeURIComponent('fs-' + uid) + '/one'); }
    catch (e) { bad(/not found|404/i.test(e.message) ? 'Sumsub has no identity check for this trader yet.' : /permission|401|403|forbidden|unauthori/i.test(e.message) ? "Sumsub refused: the App Token can't read applicants. In Sumsub, give the token the permissions View applicants and View applicant's personal data, then save it again in Integrations." : 'Sumsub did not answer: ' + e.message, 404); }
    id = j.id; insp = j.inspectionId;
    if (id) await db.q("UPDATE users SET kyc = COALESCE(kyc,'{}'::jsonb) || $2::jsonb WHERE id=$1", [uid, JSON.stringify({ applicantId: id, inspectionId: insp || null })]);
  }
  if (!id) bad('Sumsub has no identity check for this trader yet.', 404);
  return { c, id, insp };
}
async function kycDocs(uid) {
  const A = await applicantOf(uid); let j;
  try { j = await I.sumsub(A.c, 'GET', '/resources/applicants/' + A.id + '/metadata/resources'); }
  catch (e) { j = await I.sumsub(A.c, 'GET', '/applicants/' + A.id + '/metadata/resources').catch((e2) => bad('Sumsub did not list the documents: ' + e2.message, 502)); }
  const items = (j.items || []).filter((x) => x && x.id).map((x) => { const d = x.idDocDef || {}; const rr = x.reviewResult || {};
    return { id: String(x.id), type: DOC_NAME[d.idDocType] || String(d.idDocType || 'Document').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (m) => m.toUpperCase()),
      side: d.idDocSubType === 'FRONT_SIDE' ? 'Front' : d.idDocSubType === 'BACK_SIDE' ? 'Back' : '', country: d.country || '', added: x.addedDate || null,
      answer: rr.reviewAnswer || '', why: [].concat(rr.rejectLabels || []).join(', ').replace(/_/g, ' ').toLowerCase(), inactive: !!x.deactivated, mime: (x.fileMetadata || {}).fileType || '' }; });
  // the current photos first, the ones replaced later at the end
  items.sort((a, b) => (a.inactive - b.inactive) || String(b.added || '').localeCompare(String(a.added || '')));
  return { applicant: A.id, items };
}
async function kycImage(uid, imageId, preview) {
  if (!/^\d{1,20}$/.test(String(imageId))) bad('Not found', 404);
  const A = await applicantOf(uid); const q = preview ? '?preview=true' : '';
  try { return await I.sumsubFile(A.c, '/resources/applicants/' + A.id + '/resources/' + imageId + q); }
  catch (e) { if (!A.insp) throw e; return I.sumsubFile(A.c, '/resources/inspections/' + A.insp + '/resources/' + imageId + q); } // Sumsub's older path for the same file
}

// ---------- Track1099 ----------
// Without Track1099 the trader fills in a simple W-9 or W-8BEN in Settings, Tax Form. The full form is kept for staff
// (kv taxform.<user id>, never sent to the browser); only the last 4 of the tax number are shown back.
async function taxSelf(user, b) {
  const formType = user.country === 'United States' ? 'W-9' : 'W-8BEN';
  if (user.tax_status === 'on_file') bad('Your tax form is already on file.');
  const name = clean(b.name, 120); if (name.length < 3) bad('Enter your full legal name.');
  const tin = clean(b.tin, 40).replace(/[\s-]/g, '');
  if (formType === 'W-9' && !/^\d{9}$/.test(tin)) bad('Enter your 9-digit SSN or EIN.');
  if (formType === 'W-8BEN' && !/^[A-Za-z0-9]{4,30}$/.test(tin)) bad('Enter the tax number from your country of residence.');
  const address = clean(b.address, 200); if (address.length < 8) bad('Enter your full street address.');
  const crow = require('./phone').DIAL.find((x) => x[0].toLowerCase() === clean(b.country, 60).toLowerCase()); if (!crow) bad('Choose your country from the list.');
  if (formType === 'W-9' && crow[0] !== 'United States') bad('A W-9 is for US persons. Contact support if you live outside the US.');
  if (formType === 'W-8BEN' && crow[0] === 'United States') bad('A W-8BEN is for people outside the US. Contact support if you live in the US.');
  if (b.certify !== true) bad('Check the box to confirm the form is correct.');
  if (clean(b.signature, 120).toLowerCase() !== name.toLowerCase()) bad('Type your full legal name to sign, exactly as above.');
  // The tax number and address are encrypted at rest (same key as wallet addresses); read them back with taxFormOf()
  const form = { formType, name, tin: I.enc(tin), tinLast4: tin.slice(-4), address: I.enc(address), country: crow[0], signedAt: new Date().toISOString() };
  await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', ['taxform.' + user.id, JSON.stringify(form)]);
  await db.q("UPDATE users SET tax_status='on_file', tax_ref=$2 WHERE id=$1", [user.id, 'self:' + formType]);
  await core.audit(user.id, 'tax.form', user.tid, { formType });
  return { ok: true, formType, onFile: true };
}
// The stored form with the tax number and address decrypted, for staff tools that need the full form
async function taxFormOf(userId) { const r = await db.one('SELECT v FROM kv WHERE k=$1', ['taxform.' + userId]); if (!r || !r.v) return null; return Object.assign({}, r.v, { tin: I.dec(r.v.tin), address: I.dec(r.v.address) }); }
// One-time on boot: forms saved before encryption was added are rewritten with the tax number and address encrypted
async function taxEncryptOld() { const rows = await db.all("SELECT k, v FROM kv WHERE k LIKE 'taxform.%'"); let n = 0;
  for (const r of rows) { const v = r.v || {}; const plain = (x) => typeof x === 'string' && x && !x.startsWith('enc:'); if (!plain(v.tin) && !plain(v.address)) continue;
    if (plain(v.tin)) { if (!v.tinLast4) v.tinLast4 = v.tin.slice(-4); v.tin = I.enc(v.tin); } if (plain(v.address)) v.address = I.enc(v.address);
    await db.q('UPDATE kv SET v=$2 WHERE k=$1', [r.k, JSON.stringify(v)]); n++; }
  return n; }
async function taxForm(user, body) {
  const c = await I.cfg('track1099'); if (!c) { if (body && body.formType !== undefined) return taxSelf(user, body); bad('Fill in the tax form in Settings, Tax Form.'); }
  // Avalara emails the trader a secure link to their W-9 (US) or W-8BEN (everyone else); we check back for the signature
  const formType = user.country === 'United States' ? 'W-9' : 'W-8BEN';
  let companyId; try { companyId = await I.t1099Company(c); } catch (e) { console.error('track1099 company', e.message); bad('Tax forms are not fully set up yet. Contact support.'); }
  const d = await I.t1099(c, 'POST', '/w9/forms/$create-and-send-email', { type: formType === 'W-9' ? 'W9' : 'W8Ben', companyId, referenceId: user.tid, email: user.email, name: `${user.first} ${user.last}`.trim() });
  await db.q("UPDATE users SET tax_status='requested', tax_ref=$2 WHERE id=$1", [user.id, String(d.id || '')]);
  await core.audit(user.id, 'tax.request', user.tid, { formType });
  return { formType, url: null, emailed: true, id: d.id };
}
// Is a tax form needed before a payout? Only while the tax form provider (Track1099 / Avalara) is connected and Compliance has not
// switched off "hold payouts without a form" (the same test staff approval uses, admin.js). Payout requests and the dashboard use it.
async function taxRequired() {
  if (!(await I.on('track1099'))) return false;
  const st = ((await db.one("SELECT v FROM kv WHERE k='store.compliance.settings'")) || {}).v || {};
  return st.holdNoForm !== false;
}
async function taxSync(user) {
  if (user.tax_status !== 'requested' || !user.tax_ref) return user.tax_status;
  const c = await I.cfg('track1099'); if (!c) return user.tax_status;
  try { const a = await I.t1099(c, 'GET', '/w9/forms/' + encodeURIComponent(user.tax_ref)); const st = String((a.entryStatus && a.entryStatus.status) || '').toLowerCase(); if (a.signedDate || /signed|complete/.test(st)) { await db.q("UPDATE users SET tax_status='on_file' WHERE id=$1", [user.id]); return 'on_file'; } } catch (e) { /* keep status */ }
  return user.tax_status;
}

// ---------- Rise ----------
// riseEmail: the Rise account email the trader saved with their Rise payout method (their sign-in email when left out)
async function riseInvite(user, riseEmail) {
  const c = await I.cfg('rise'); if (!c || !c.privateKey || !c.teamNanoid) return null;
  try {
    const cl = await I.rise(c);
    await cl.invites.send({ nanoid: c.teamNanoid, invites: [{ email: riseEmail || user.email }], role: 'contractor' });
    await db.q("UPDATE users SET rise_status='invited' WHERE id=$1", [user.id]);
    return 'invited';
  } catch (e) { console.error('rise invite', e.message); return 'error: ' + e.message; }
}
async function riseFindUser(cl, team, email) {
  let offset = 0;
  for (let i = 0; i < 20; i++) {
    const r = await cl.teams.getUsers({ team_nanoid: team, offset, limit: 100 }).catch(() => cl.teams.getUsers({ team_nanoid: team }));
    const u = (r.data.users || []).find((x) => String(x.email).toLowerCase() === email.toLowerCase()); if (u) return u;
    const pg = r.data.pagination; if (!pg || !pg.has_more) return null; offset = pg.next_offset;
  }
  return null;
}
async function riseSend(actorId, code, batchId) {
  const c = await I.cfg('rise'); if (!c || !c.privateKey) bad('Rise is not connected. Add the keys in Settings, Integrations.');
  const p = await db.one('SELECT p.*, u.email FROM payouts p JOIN users u ON u.id=p.user_id WHERE p.code=$1', [clean(code, 30)]);
  if (!p) bad('Payout not found', 404); await core.canSend(p.code);
  const cl = await I.rise(c);
  // Paid to the Rise email saved with the payout method; older Rise methods have none and use the trader's sign-in email
  const saved = p.dest ? I.dec(p.dest) : ''; const riseTo = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(saved) ? saved : p.email;
  const ru = await riseFindUser(cl, c.teamNanoid, riseTo);
  if (!ru) { await riseInvite({ id: p.user_id, email: p.email }, riseTo); bad('This trader has not joined your Rise team yet. We sent them a new invite.'); }
  const r = await cl.payments.sendPayment({ from: c.teamNanoid, to: [{ to: ru.nanoid, amount_cents: Math.round(Number(p.amount) * 100), currency_symbol: 'USD' }], pay_now: true, idempotencyKey: 'fs-' + p.code });
  if (r.failed_payments && r.failed_payments.length) bad('Rise did not send it: ' + JSON.stringify(r.failed_payments[0]).slice(0, 200));
  const tx = r.data && (r.data.transaction || r.data.transaction_nanoid || r.data.nanoid);
  await db.q('UPDATE payouts SET provider_ref=$2 WHERE id=$1', [p.id, typeof tx === 'string' ? tx : JSON.stringify(tx || {}).slice(0, 200)]);
  await core.reviewPayout(actorId, p.code, 'pay', 'Sent through Rise', batchId, { sent: true });
  await db.q("UPDATE users SET rise_status='active' WHERE id=$1", [p.user_id]);
  return { ok: true, tx };
}
async function riseHook(req, res) {
  const c = await I.cfg('rise'); if (!c || !c.webhookSecret) return res.status(400).send('not configured');
  try {
    const { WebhookValidator } = await import('@riseworks/sdk');
    const ev = new WebhookValidator(c.webhookSecret).validateEvent(req.body.toString('utf8'), req.headers['x-rise-signature']);
    const t = ev.event_type || ''; const email = ev.data && (ev.data.email || (ev.data.user && ev.data.user.email));
    if (/invite\.(accepted|completed)/.test(t) && email) await db.q("UPDATE users SET rise_status='active' WHERE lower(email)=lower($1) OR id IN (SELECT user_id FROM payout_methods WHERE rail='Rise' AND dest_hash=$2)", [email, I.mac('Rise:' + String(email).toLowerCase())]);
    await pay.hookLog('rise', t, true, email || ''); res.json({ received: true });
  } catch (e) { await pay.hookLog('rise', 'bad signature', false, e.message); res.status(400).send('bad signature'); }
}

module.exports = { KYC_NO_LINE, kycSync, taxRequired, sumsubToken, sumsubHook, kycDocs, kycImage, taxForm, taxFormOf, taxEncryptOld, taxSync, riseInvite, riseSend, riseHook };
