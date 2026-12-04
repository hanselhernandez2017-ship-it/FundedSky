// Local stand-in for Sumsub (SUMSUB_BASE=http://127.0.0.1:18765). Answers every call with plausible JSON; never talks to Sumsub.
const http = require('http');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
// The applicant belongs to the trader the test is checking (flows.applicantNow refuses one that names another user): the last
// userId asked for a token, or the externalUserId looked up, is the one every applicant answer names
let ext = 'fs-1';
// The applicant's current review, as Sumsub would report it (applicantNow trusts it over the event): GREEN unless the test sets
// another one with POST /__review { reviewAnswer, reviewRejectType, moderationComment } (the stand-in's own control, not a Sumsub path)
let review = { reviewStatus: 'completed', reviewResult: { reviewAnswer: 'GREEN' } };
http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
    const u = req.url; console.log(new Date().toISOString(), req.method, u);
    const j = (o) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    if (u === '/__review' && req.method === 'POST') { try { review = { reviewStatus: 'completed', reviewResult: JSON.parse(body || '{}') }; } catch (e) { /* keep */ } return j({ ok: true }); }
    { const m = /externalUserId=(fs-\d+)/.exec(decodeURIComponent(u)); if (m) ext = m[1]; }
    if (/accessTokens/.test(u)) { try { const id = String(JSON.parse(body || '{}').userId || ''); if (/^fs-\d+$/.test(id)) { ext = id; review = { reviewStatus: 'completed', reviewResult: { reviewAnswer: 'GREEN' } }; } } catch (e) { /* not JSON */ } return j({ token: '_act-night-' + Date.now(), userId: 'x' }); }
    if (/\/resources\/inspections\/[^/]+\/resources\//.test(u)) { res.setHeader('Content-Type', 'image/png'); return res.end(PNG); }
    if (/\/requiredIdDocsStatus/.test(u)) return j({ IDENTITY: { reviewResult: { reviewAnswer: 'GREEN' }, imageIds: [111] } });
    if (/\/metadata\/resources/.test(u)) return j({ items: [{ id: 'img1', fileMetadata: { fileName: 'front.png', fileType: 'png' }, idDocDef: { idDocType: 'PASSPORT' }, reviewResult: { reviewAnswer: 'GREEN' } }] });
    if (/\/resources\/applicants\//.test(u)) return j({ id: 'app-night-1', inspectionId: 'insp-night-1', externalUserId: ext, info: { firstName: 'Night', lastName: 'Sumsub', dob: '1990-05-06', country: 'USA', idDocs: [{ idDocType: 'PASSPORT', country: 'USA', number: 'P12345678', firstName: 'Night', lastName: 'Sumsub', dob: '1990-05-06' }] }, review });
    j({ ok: true });
  });
}).listen(18765, '127.0.0.1', () => console.log('sumsub stub on 18765'));
