// Local stand-in for Sumsub (SUMSUB_BASE=http://127.0.0.1:18765). Answers every call with plausible JSON; never talks to Sumsub.
const http = require('http');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
    const u = req.url; console.log(new Date().toISOString(), req.method, u);
    const j = (o) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    if (/accessTokens/.test(u)) return j({ token: '_act-night-' + Date.now(), userId: 'x' });
    if (/\/resources\/inspections\/[^/]+\/resources\//.test(u)) { res.setHeader('Content-Type', 'image/png'); return res.end(PNG); }
    if (/\/requiredIdDocsStatus/.test(u)) return j({ IDENTITY: { reviewResult: { reviewAnswer: 'GREEN' }, imageIds: [111] } });
    if (/\/metadata\/resources/.test(u)) return j({ items: [{ id: 'img1', fileMetadata: { fileName: 'front.png', fileType: 'png' }, idDocDef: { idDocType: 'PASSPORT' }, reviewResult: { reviewAnswer: 'GREEN' } }] });
    if (/\/resources\/applicants\//.test(u)) return j({ id: 'app-night-1', inspectionId: 'insp-night-1', externalUserId: 'fs-1', info: { firstName: 'Night', lastName: 'Sumsub', dob: '1990-05-06', country: 'USA', idDocs: [{ idDocType: 'PASSPORT', country: 'USA', number: 'P12345678', firstName: 'Night', lastName: 'Sumsub', dob: '1990-05-06' }] }, review: { reviewResult: { reviewAnswer: 'GREEN' } } });
    j({ ok: true });
  });
}).listen(18765, '127.0.0.1', () => console.log('sumsub stub on 18765'));
