// Integration flows: identity (Sumsub), tax forms (Track1099), payouts (Rise), and their webhooks.
const crypto = require('crypto');
const db = require('./db');
const core = require('./core');
const I = require('./integrations');
const { bad, clean, HttpError } = require('./util');
const pay = require('./payments');
// What a trader is told when an identity check is rejected and nobody wrote them a reason: neutral, never a cause we did not check
const KYC_NO_LINE = "We couldn't verify your identity with the details provided. Please check them and try again, or contact support.";

// ---------- Sumsub ----------
async function sumsubToken(user) {
  const c = await I.cfg('sumsub'); if (!c) bad('Identity checks are not switched on yet. Use the form instead.');
  const j = await I.sumsub(c, 'POST', '/resources/accessTokens/sdk', { userId: 'fs-' + user.id, levelName: c.levelName, ttlInSecs: 1800, applicantIdentifiers: { email: user.email } });
  // only a trader who has not started is marked submitted here: a final rejection stays rejected (a check that may be tried again
  // is 'none'), and Sumsub's own events move the status from now on
  await db.q("UPDATE users SET kyc_status='submitted', kyc_ref='fs-' || id WHERE id=$1 AND kyc_status='none'", [user.id]);
  return { token: j.token, level: c.levelName };
}
// When Sumsub made the event (createdAtMs "2026-11-29 13:23:19.111", in UTC), in ms; NaN when it is missing
const sumsubAt = (ev) => { const v = String(ev.createdAtMs || ev.createdAt || ''); return v ? Date.parse(v.replace(' ', 'T') + (/Z|[+-]\d\d:?\d\d$/.test(v) ? '' : 'Z')) : NaN; };
async function sumsubHook(req, res) {
  const H = require('./hooks');
  // checked with the saved secret even while Sumsub is switched off in Settings (a result can still arrive)
  const c = await H.stored('sumsub'); if (!c || !c.webhookSecret) { await H.refused('sumsub', req, 'not configured'); return res.status(400).send('not configured'); }
  // Only SHA-256 or SHA-512 (the sender cannot pick the weak SHA-1), compared in constant time
  const raw = req.body; const alg = String(req.headers['x-payload-digest-alg'] || 'HMAC_SHA256_HEX');
  const h = alg === 'HMAC_SHA512_HEX' ? 'sha512' : alg === 'HMAC_SHA256_HEX' ? 'sha256' : null;
  const got = String(req.headers['x-payload-digest'] || '').toLowerCase(); const exp = h ? H.hmac(h, c.webhookSecret, raw) : '';
  if (!exp || !/^[a-f0-9]+$/.test(got) || !H.same(got, exp)) { await H.refused('sumsub', req, 'bad signature'); return res.status(400).send('bad signature'); }
  let ev; try { ev = JSON.parse(raw.toString('utf8')); } catch (e) { return res.status(400).send('not json'); }
  if (!ev || typeof ev !== 'object') return res.status(400).send('not json');
  const type = String(ev.type || '').slice(0, 60);
  // An old signed event sent again (a replay) must not change anyone's identity status: events older than 7 days are ignored,
  // and the same event is handled once (webhook_events, by the body's digest). An event with no readable time (createdAtMs) cannot
  // be dated, so it is refused (400, logged) rather than let past the age check.
  { const at = sumsubAt(ev); if (!Number.isFinite(at)) { await H.log('sumsub', 'no event time refused', false, type); return res.status(400).json({ ok: false, error: 'no event time' }); }
    if (Date.now() - at > 7 * 864e5) { await H.log('sumsub', 'old event ignored', false, type); return res.json({ ok: true, ignored: 'old' }); } }
  // On the live site, sandbox events and events for another verification level never change a trader
  if (H.PROD && (ev.sandboxMode === true || (ev.levelName && c.levelName && ev.levelName !== c.levelName))) { await H.log('sumsub', ev.sandboxMode === true ? 'sandbox event ignored' : 'other level ignored', false, type); return res.json({ ok: true, ignored: ev.sandboxMode === true ? 'sandbox' : 'level' }); }
  const dg = 'body:' + crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
  let r;
  // marked seen before it is handled (two deliveries at once are handled once); a failure takes the mark back and answers 500,
  // so Sumsub's retry is handled instead of being dropped as a repeat
  try { r = await H.once('sumsub', dg, () => sumsubHandle(ev, c)); }
  catch (e) { console.error('sumsub hook', type, e && e.message); await H.log('sumsub', type, false, String((e && e.message) || e).slice(0, 200)); return res.status(500).json({ ok: false }); }
  if (r.busy) return H.busy(res, 'sumsub', dg);
  if (r.repeat) { await H.log('sumsub', 'repeat ignored', true, type); return res.json({ ok: true, ignored: 'repeat' }); }
  const out = r.out || {};
  await H.log('sumsub', type, true, JSON.stringify({ user: String(ev.externalUserId || '').slice(0, 30), applicant: String(ev.applicantId || '').slice(0, 40), applied: out.applied || null, skipped: out.skipped || undefined, from: out.from || undefined }));
  res.json({ ok: true });
}
// The applicant as Sumsub has it now. Events can arrive late or out of order, so what is applied is Sumsub's current review, not the
// event's. { from: 'sumsub', review } normally; { from: 'event' } when the saved App Token cannot read applicants (401/403: the
// event is used, guarded by its time); { skip } when the applicant is not this trader's. Sumsub down or failing: throws (500, retried).
async function applicantNow(c, ev, uid) {
  const id = String(ev.applicantId || '');
  if (!c.appToken || !c.secretKey || !/^[A-Za-z0-9_-]{6,64}$/.test(id)) return { from: 'event' };
  let j; try { j = await I.sumsub(c, 'GET', '/resources/applicants/' + id + '/one'); }
  catch (e) {
    if (e && (e.sumsubStatus === 401 || e.sumsubStatus === 403)) return { from: 'event', why: 'token cannot read applicants' };
    if (e && e.sumsubStatus === 404) return { skip: 'applicant not found' };
    throw e;
  }
  if (String(j.externalUserId || '') !== 'fs-' + uid) return { skip: 'applicant belongs to another user' };
  const rv = j.review || {}; const lvl = rv.levelName || j.levelName || '';
  if (require('./hooks').PROD && lvl && c.levelName && lvl !== c.levelName) return { skip: 'other level' };
  return { from: 'sumsub', review: rv, applicantId: j.id || id };
}
// Sets the trader's status and returns what it was before (null: no such trader)
async function kycSet(uid, status, patch) {
  return db.one(`UPDATE users u SET kyc_status=$2, kyc = COALESCE(u.kyc,'{}'::jsonb) || $3::jsonb FROM (SELECT id, kyc_status AS prev FROM users WHERE id=$1 FOR UPDATE) p
    WHERE u.id=p.id RETURNING p.prev, u.tid`, [uid, status, JSON.stringify(patch || {})]);
}
// What a verified Sumsub event changes (sumsubHook has checked the signature, its age and that it is new). The trader, the emails
// and the alerts change only when the status actually changes, so a repeat or a late event sends nothing twice.
// A trader whose personal data was deleted (admin.js anonymize) never gets details back from Sumsub: a late event or a staff Sync KYC
// would otherwise copy their name and documents in again
const deletedUser = async (uid) => !!(await db.one("SELECT 1 FROM users WHERE id=$1 AND email LIKE '%@deleted.fundedsky.invalid'", [uid]));
async function sumsubHandle(ev, c) {
  const ext = String(ev.externalUserId || ''); const uid = /^fs-\d{1,9}$/.test(ext) ? parseInt(ext.slice(3), 10) : 0;
  if (!uid) return { skipped: 'no trader' };
  if (await deletedUser(uid)) return { skipped: 'personal data deleted' };
  if (!['applicantReviewed', 'applicantPending', 'applicantCreated'].includes(ev.type)) return { skipped: 'type' };
  // sumsubHook refuses an event with no time; checked again here so the older-than-the-last-event guard below can never be skipped
  const at = sumsubAt(ev); if (!Number.isFinite(at)) return { skipped: 'no event time' };
  const now = await applicantNow(c, ev, uid);
  if (now.skip) return { skipped: now.skip };
  let state;
  if (now.from === 'sumsub') {
    state = now.review;
    await db.q("UPDATE users SET kyc = COALESCE(kyc,'{}'::jsonb) || jsonb_build_object('lastEventAt', GREATEST(COALESCE((kyc->>'lastEventAt')::bigint, 0), $2::bigint)) WHERE id=$1", [uid, at]);
  } else {
    // only the event to go on: one older than the last event applied for this trader is skipped
    if (!(await db.one("UPDATE users SET kyc = COALESCE(kyc,'{}'::jsonb) || jsonb_build_object('lastEventAt', $2::bigint) WHERE id=$1 AND COALESCE((kyc->>'lastEventAt')::bigint, 0) <= $2 RETURNING id", [uid, at]))) return { skipped: 'older than the last event', from: 'event' };
    state = ev.type === 'applicantReviewed' ? { reviewStatus: 'completed', reviewResult: ev.reviewResult || {} } : { reviewStatus: 'pending' };
  }
  const rr = (state && state.reviewResult) || {}; const ans = state && state.reviewStatus === 'completed' ? rr.reviewAnswer : null;
  const applicantId = now.applicantId || ev.applicantId || null; let applied = null; let r = null;
  // A pass whose details match another sign-up (identity.matchesFor: the same legal name and date of birth, or the same document)
  // is not applied: the check waits in Users › KYC Reviews (kyc.dup names the match) and two staff members approve it by hand
  // (admin.js). The details are read from Sumsub first; when they cannot be read, the details already on file are matched.
  let dup = [];
  if (ans === 'GREEN') {
    const cur = await db.one('SELECT kyc_status FROM users WHERE id=$1', [uid]);
    if (cur && cur.kyc_status !== 'verified') { await kycSync(uid).catch((e) => console.error('kyc details', uid, e.message)); dup = await require('./identity').matchesFor(uid, ((await db.one('SELECT kyc FROM users WHERE id=$1', [uid])) || {}).kyc || {}).catch(() => []); }
  }
  if (ans === 'GREEN' && dup.length) {
    const p = await db.one(`UPDATE users u SET kyc_status='submitted', kyc = COALESCE(u.kyc,'{}'::jsonb) || $2::jsonb FROM (SELECT id, kyc_status AS prev, COALESCE(kyc ? 'dup', false) AS had FROM users WHERE id=$1 FOR UPDATE) p WHERE u.id=p.id AND p.prev <> 'verified' RETURNING p.prev, p.had, u.tid`,
      [uid, JSON.stringify({ provider: 'Sumsub', applicantId, dup: { with: dup.map((m) => m.tid), why: [...new Set(dup.flatMap((m) => m.why))], at: new Date().toISOString(), sumsub: 'GREEN' } })]);
    // a repeat of the same result (Sumsub resends, or a second GREEN while the check already waits for staff): no second audit or alert
    if (p) { r = p; applied = 'submitted'; } if (p && !(p.prev === 'submitted' && p.had)) { await core.audit(null, 'kyc.duplicate', p.tid || String(uid), { with: dup.map((m) => m.tid), why: [...new Set(dup.flatMap((m) => m.why))], step: 'Sumsub passed; held for two staff approvals' });
      I.alert('kyc', `:busts_in_silhouette: Identity check for user ${uid} passed at Sumsub but matches another sign-up (${dup.map((m) => m.tid).join(', ')}). It waits in Users, KYC Reviews for two approvals.`); }
  } else if (ans === 'GREEN') {
    r = await kycSet(uid, 'verified', { provider: 'Sumsub', applicantId, at: new Date().toISOString() }); applied = 'verified';
    kycSync(uid).catch((e) => console.error('kyc details', uid, e.message));
    if (r && r.prev !== 'verified') { require('./mail').t('kycok', uid, { url: require('./auth').BASE() + '/app#payouts' }); await core.notify(null, uid, 'Identity verified', 'You can now receive payouts.', 'settings?tab=identity'); }
  } else if (ans === 'RED') {
    const final = rr.reviewRejectType === 'FINAL'; applied = final ? 'rejected' : 'none';
    r = await kycSet(uid, applied, { provider: 'Sumsub', applicantId });
    if (r && r.prev !== applied) { require('./mail').t(final ? 'kycno' : 'kycmore', uid, { reason: String(rr.moderationComment || KYC_NO_LINE).slice(0, 200), url: require('./auth').BASE() + '/app#settings?tab=identity' }); await core.notify(null, uid, final ? 'We could not verify your identity' : 'Your identity check needs another look', String(rr.moderationComment || 'Open Settings, Identity to try again.').slice(0, 200), 'settings?tab=identity'); I.alert('kyc', `:x: Identity check failed for user ${uid} (${final ? 'final' : 'retry allowed'})`); }
  } else if (state && state.reviewStatus) {
    // not reviewed yet (created, pending, queued, on hold): waiting for Sumsub. A verified trader stays verified until a new result.
    const p = await db.one(`UPDATE users u SET kyc_status='submitted' FROM (SELECT id, kyc_status AS prev FROM users WHERE id=$1 FOR UPDATE) p WHERE u.id=p.id AND p.prev NOT IN ('verified','submitted') RETURNING p.prev, u.tid`, [uid]);
    if (p) { r = p; applied = 'submitted'; }
  }
  if (r && r.prev !== applied) {
    await core.audit(null, 'kyc.sumsub', r.tid || String(uid), { from: r.prev, to: applied, event: ev.type, source: now.from, applicant: applicantId, reject: ans === 'RED' ? rr.reviewRejectType || null : undefined });
    if (ans === 'GREEN' || ans === 'RED') { const wu = await db.one('SELECT tid, email, kyc_status FROM users WHERE id=$1', [uid]); if (wu) I.outHooks('kyc', `Identity check ${wu.kyc_status}`, { user: { id: wu.tid, email: wu.email }, status: wu.kyc_status, provider: 'Sumsub', answer: ans, at: new Date().toISOString() }); }
  }
  return { applied: r && r.prev !== applied ? applied : null, from: now.from };
}

// ---------- Identity details from Sumsub ----------
// What Sumsub read from the ID (legal name, date of birth, country, document type, last 4 of the number) is copied onto the trader,
// in the same shape the manual form saves, so the back office checks (name matches, over 18, country) work for Sumsub checks too.
const ISO3 = Object.fromEntries('AFGAF AGOAO ALBAL ANDAD AREAE ARGAR ARMAM ATGAG AUSAU AUTAT AZEAZ BDIBI BELBE BENBJ BFABF BGDBD BGRBG BHRBH BHSBS BIHBA BLRBY BLZBZ BOLBO BRABR BRBBB BRNBN BTNBT BWABW CAFCF CANCA CHECH CHLCL CHNCN CIVCI CMRCM CODCD COGCG COLCO COMKM CPVCV CRICR CUBCU CYPCY CZECZ DEUDE DJIDJ DMADM DNKDK DOMDO DZADZ ECUEC EGYEG ERIER ESPES ESTEE ETHET FINFI FJIFJ FRAFR FSMFM GABGA GBRGB GEOGE GHAGH GINGN GMBGM GNBGW GNQGQ GRCGR GRDGD GTMGT GUYGY HKGHK HNDHN HRVHR HTIHT HUNHU IDNID INDIN IRLIE IRNIR IRQIQ ISLIS ISRIL ITAIT JAMJM JORJO JPNJP KAZKZ KENKE KGZKG KHMKH KIRKI KNAKN KORKR KWTKW LAOLA LBNLB LBRLR LBYLY LCALC LIELI LKALK LSOLS LTULT LUXLU LVALV MACMO MARMA MCOMC MDAMD MDGMG MDVMV MEXMX MHLMH MKDMK MLIML MLTMT MMRMM MNEME MNGMN MOZMZ MRTMR MUSMU MWIMW MYSMY NAMNA NERNE NGANG NICNI NLDNL NORNO NPLNP NRUNR NZLNZ OMNOM PAKPK PANPA PERPE PHLPH PLWPW PNGPG POLPL PRIPR PRKKP PRTPT PRYPY PSEPS QATQA ROURO RUSRU RWARW SAUSA SDNSD SENSN SGPSG SLBSB SLESL SLVSV SMRSM SOMSO SRBRS SSDSS STPST SURSR SVKSK SVNSI SWESE SWZSZ SYCSC SYRSY TCDTD TGOTG THATH TJKTJ TKMTM TLSTL TONTO TTOTT TUNTN TURTR TUVTV TWNTW TZATZ UGAUG UKRUA URYUY USAUS UZBUZ VATVA VCTVC VENVE VNMVN VUTVU WSMWS YEMYE ZAFZA ZMBZM ZWEZW XKXXK'.split(' ').map((x) => [x.slice(0, 3), x.slice(3)]));
const countryName = (c) => { c = String(c || '').toUpperCase(); const a2 = c.length === 3 ? ISO3[c] : c; const row = require('./phone').DIAL.find((x) => x[1] === a2); return row ? row[0] : ''; };
async function kycSync(uid) {
  if (await deletedUser(uid)) bad('This trader\'s personal data was deleted. Nothing is copied from Sumsub.', 409);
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
// Rise sends are claimed before any money moves, and anything that goes wrong once Rise may have the payment is "unknown":
//  1. claim: send_state='sending' on an approved payout with no provider_ref and no claim (one UPDATE, so two clicks, two staff or a
//     batch plus a single Send cannot both pass). Nothing claimed: refused.
//  2. prepare (Rise's typed data, no money moves): an error or failed_payments releases the claim and refuses as before. duplicates
//     (Rise has seen this payment) stops before signing and marks it unknown: it may already be paid.
//  3. execute (money moves): from here any error, and any error while recording it, leaves send_state='unknown' with the error in
//     send_note and alerts Finance. Never 'failed': Retry would send again and Deny would give the gross back after it left.
//  4. Finance checks Rise and records Sent or Not Sent (core.riseResolve via admin /payouts/:code/rise-resolve).
// The SDK's sendPayment is kept (it checks the typed data against the request before signing); a per-call view of the client's
// payments object watches its two steps, so the shared client is never changed.
const RISE_UNKNOWN = 'Rise may have this payment. Check it in Rise, then record Sent or Not Sent on the payout.';
async function riseUnknown(actorId, p, why, ref) {
  await db.q("UPDATE payouts SET send_state='unknown', send_note=$2, provider_ref=COALESCE($3, provider_ref) WHERE id=$1", [p.id, String(why || '').slice(0, 300), ref || null]);
  await core.audit(actorId, 'payout.rise.unknown', p.code, { error: String(why || '').slice(0, 300), ref: ref || undefined });
  I.alert('finance', `:rotating_light: Rise send for payout ${p.code} (${p.tid || 'trader'}) has an unknown result: ${String(why || '').slice(0, 200)}. Check it in Rise, then record Sent or Not Sent in Finance, Payouts. Do not resend or deny it before that.`);
}
// A Rise claim (send_state 'sending') older than 10 minutes means the server stopped mid-send: the money may or may not have left.
// Nothing is changed here; Finance is alerted once per claim (auto_sent key) to check Rise and record Sent or Not Sent.
// Runs from the automations run (about 20 seconds after boot, then every 15 minutes, so the nightly run is covered).
const RISE_STALE_MIN = 10;
async function riseStale() {
  const rows = await db.all(`SELECT p.code, p.send_at, u.tid FROM payouts p JOIN users u ON u.id=p.user_id WHERE p.send_state='sending' AND p.send_at < now() - make_interval(mins => $1) ORDER BY p.send_at LIMIT 50`, [RISE_STALE_MIN]);
  const sent = [];
  for (const p of rows) {
    if (!(await require('./automations').once('risestale:' + p.code + ':' + new Date(p.send_at).getTime()))) continue;
    await core.audit(null, 'payout.rise.stale', p.code, { sendAt: p.send_at, minutes: Math.round((Date.now() - new Date(p.send_at)) / 60000) }).catch(() => {});
    I.alert('finance', `:rotating_light: Rise send for payout ${p.code} (${p.tid || 'trader'}) started ${Math.round((Date.now() - new Date(p.send_at)) / 60000)} minutes ago and never finished. Check it in Rise, then record Sent or Not Sent in Finance, Payouts. Do not resend or deny it before that.`);
    sent.push(p.code);
  }
  return sent;
}
async function riseSend(actorId, code, batchId) {
  const c = await I.cfg('rise'); if (!c || !c.privateKey) bad('Rise is not connected. Add the keys in Settings, Integrations.');
  const p = await db.one('SELECT p.*, u.email, u.tid FROM payouts p JOIN users u ON u.id=p.user_id WHERE p.code=$1', [clean(code, 30)]);
  if (!p) bad('Payout not found', 404);
  if (!/rise/i.test(p.rail || '')) bad('This payout goes to ' + (p.rail || 'another method') + ', not Rise. Send it by hand, then use Mark Sent.');
  if (p.send_state || p.provider_ref) { const e = new HttpError(409, p.send_state === 'sending' ? 'This payout is being sent through Rise right now.' : RISE_UNKNOWN); e.keep = true; throw e; }
  await core.canSend(p.code, actorId);
  const cl = await I.rise(c);
  // Paid to the Rise email saved with the payout method; older Rise methods have none and use the trader's sign-in email
  const saved = p.dest ? I.dec(p.dest) : ''; const riseTo = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(saved) ? saved : p.email;
  const ru = await riseFindUser(cl, c.teamNanoid, riseTo);
  if (!ru) { await riseInvite({ id: p.user_id, email: p.email }, riseTo); bad('This trader has not joined your Rise team yet. We sent them a new invite.'); }
  // 1. the claim
  const got = await db.one("UPDATE payouts SET send_state='sending', send_at=now(), send_note=NULL WHERE id=$1 AND status='approved' AND provider_ref IS NULL AND send_state IS NULL RETURNING id", [p.id]);
  if (!got) { const e = new HttpError(409, 'This payout is already being sent, was sent, or is no longer approved. Reload the page.'); e.keep = true; throw e; }
  const release = () => db.q("UPDATE payouts SET send_state=NULL, send_at=NULL WHERE id=$1 AND send_state='sending'", [p.id]);
  let step = 'prepare'; let ref = null;
  const rp = cl.payments;
  const view = Object.create(rp, {
    getPaymentTypedData: { value: async (d, k) => { const r0 = await rp.getPaymentTypedData(d, k); const dd = (r0 && r0.data) || {};
      if (Array.isArray(dd.duplicates) && dd.duplicates.length) { step = 'duplicate'; throw new Error('Rise reports this payment as a duplicate of one it already has: ' + JSON.stringify(dd.duplicates[0]).slice(0, 160)); }
      if (Array.isArray(dd.failed_payments) && dd.failed_payments.length) { step = 'refused'; throw new Error('Rise did not send it: ' + JSON.stringify(dd.failed_payments[0]).slice(0, 200)); }
      step = 'signing'; return r0; } },
    executePaymentWithSignedData: { value: async (d, k) => { step = 'execute'; return rp.executePaymentWithSignedData(d, k); } },
  });
  let r;
  try {
    // The trader gets their share plus any Fee Back refund (payouts.fee_refund, paid on top of the first payout, never from the account)
    r = await rp.sendPayment.call(view, { from: c.teamNanoid, to: [{ to: ru.nanoid, amount_cents: Math.round((Number(p.amount) + (Number(p.fee_refund) || 0)) * 100), currency_symbol: 'USD' }], pay_now: true, idempotencyKey: 'fs-' + p.code });
  } catch (e) {
    // prepare failed, Rise refused it, or the SDK refused to sign: no money moved, the claim goes and it can be sent again
    if (['prepare', 'refused', 'signing'].includes(step)) { await release(); if (e instanceof HttpError) throw e; bad(step === 'refused' ? e.message : 'Rise did not take the payment: ' + String(e.message || e).slice(0, 200)); }
    await riseUnknown(actorId, p, (step === 'duplicate' ? '' : 'Rise did not answer the send: ') + String(e.message || e), null);
    const x = new HttpError(409, RISE_UNKNOWN + ' (' + String(e.message || e).slice(0, 160) + ')'); x.keep = true; x.unknown = true; throw x;
  }
  try {
    if (r && Array.isArray(r.duplicates) && r.duplicates.length) throw new Error('Rise reports a duplicate: ' + JSON.stringify(r.duplicates[0]).slice(0, 160));
    const tx = r.data && (r.data.transaction || r.data.transaction_nanoid || r.data.nanoid);
    ref = typeof tx === 'string' ? tx : JSON.stringify(tx || {}).slice(0, 200);
    await db.q('UPDATE payouts SET provider_ref=$2 WHERE id=$1', [p.id, ref]);
    await core.reviewPayout(actorId, p.code, 'pay', 'Sent through Rise', batchId, { sent: true });
    await db.q('UPDATE payouts SET send_state=NULL, send_note=NULL WHERE id=$1', [p.id]);
    await db.q("UPDATE users SET rise_status='active' WHERE id=$1", [p.user_id]);
    return { ok: true, tx };
  } catch (e) {
    // Rise took it (execute answered) but recording failed: the money left, so it is never failed or sent again
    await riseUnknown(actorId, p, 'Rise accepted the send but recording it failed: ' + String(e.message || e), ref);
    const x = new HttpError(409, RISE_UNKNOWN + ' (' + String(e.message || e).slice(0, 160) + ')'); x.keep = true; x.unknown = true; throw x;
  }
}
async function riseHook(req, res) {
  const H = require('./hooks');
  // checked with the saved secret even while Rise is switched off in Settings
  const c = await H.stored('rise'); if (!c || !c.webhookSecret) { await H.refused('rise', req, 'not configured'); return res.status(400).send('not configured'); }
  let ev;
  try { const { WebhookValidator } = await import('@riseworks/sdk'); ev = new WebhookValidator(c.webhookSecret).validateEvent(req.body.toString('utf8'), req.headers['x-rise-signature']); }
  catch (e) { await H.refused('rise', req, 'bad signature'); return res.status(400).send('bad signature'); }
  const t = String(ev.event_type || '').slice(0, 80); const email = ev.data && (ev.data.email || (ev.data.user && ev.data.user.email));
  let tids = [];
  if (/invite\.(accepted|completed)/.test(t) && email) tids = (await db.all("UPDATE users SET rise_status='active' WHERE lower(email)=lower($1) OR id IN (SELECT user_id FROM payout_methods WHERE rail='Rise' AND dest_hash=$2) RETURNING tid", [email, I.mac('Rise:' + String(email).toLowerCase())])).map((x) => x.tid);
  // the log names traders by id, never by email
  await H.log('rise', t, true, tids.length ? JSON.stringify({ users: tids.slice(0, 5) }) : ''); res.json({ received: true });
}

module.exports = { KYC_NO_LINE, kycSync, sumsubHandle, taxRequired, sumsubToken, sumsubHook, kycDocs, kycImage, taxForm, taxFormOf, taxEncryptOld, taxSync, riseInvite, riseSend, riseHook, riseStale, RISE_STALE_MIN };
