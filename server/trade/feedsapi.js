// SkyX News and Economic Calendar tabs: two public read-only routes (mounted after server/trade/api.js, so the Coming Soon 503
// and the refusal codes apply) and the pollers behind them. The answers are the same for everyone.
'use strict';

const { bad, clean } = require('../util');
const NEWS = require('./news');
const ECON = require('./econ');

function mount(app, { h, limit }) {
  const lim = limit(600, 60000, 'trade-feeds');
  const pub = (res) => res.set('Cache-Control', 'public, max-age=60');
  app.get('/api/trade/news', lim, h(async (req, res) => {
    const s = clean(req.query.source, 20);
    if (s && !NEWS.SOURCES.some((x) => x.id === s)) bad('Choose a news source.');
    const out = await NEWS.list(s); pub(res); return out;
  }));
  app.get('/api/trade/calendar', lim, h(async (req, res) => { const out = await ECON.list(); pub(res); return out; }));
}
function start() { if (!require('./feed').enabled()) return; NEWS.start(); ECON.start(); }
function stop() { NEWS.stop(); ECON.stop(); }

module.exports = { mount, start, stop };
