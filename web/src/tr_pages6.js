  // ===== Packs: open packs with credits, keep the cards, use them on accounts (switched by flags.packs) =====
  // the shop, credits and history views (used only while the credits shop is on; history also from the binder)
  const PK_VIEWS = "<sc-if value=\"{{ vShop }}\" hint-placeholder-val=\"{{ true }}\">\n<section style=\"padding-top: {{ secTop }};\">\n<sc-if value=\"{{ desk }}\" hint-placeholder-val=\"{{ true }}\">\n<div style=\"display: grid; grid-template-columns: repeat({{ packCols }}, minmax(0, 1fr)); gap: {{ packGap }};\">\n<sc-for list=\"{{ packs }}\" as=\"p\" hint-placeholder-count=\"5\">\n<div style=\"display: flex; flex-direction: column; gap: 12px;\">\n<button type=\"button\" class=\"pack\" onClick=\"{{ p.pick }}\" aria-label=\"{{ p.name }}, see odds\" aria-pressed=\"{{ p.on }}\" style=\"box-shadow: {{ p.ring }}; overflow: visible;\"><dc-import name=\"PackCover\" label=\"{{ p.short }}\" pack=\"{{ p.id }}\" size=\"md\" hint-size=\"100%,300px\"></dc-import></button>\n<div style=\"flex: 1 1 auto;\"><b style=\"font-weight: 600;\">{{ p.name }}</b><div class=\"ptag\" style=\"color: var(--mu); font-size: 13px;\">{{ p.tag }}</div></div>\n<div style=\"display: flex; align-items: baseline; gap: 6px;\"><b class=\"mono\" style=\"font-weight: 500; font-size: 17px;\">{{ p.priceTxt }}</b><span style=\"color: var(--mu); font-size: 12.5px;\">credits · {{ p.usd }}</span></div>\n<sc-if value=\"{{ p.can }}\" hint-placeholder-val=\"{{ true }}\"><button type=\"button\" class=\"btn {{ p.btnCls }}\" onClick=\"{{ p.buy }}\" style=\"width: 100%;\">{{ p.btnTxt }}</button></sc-if><sc-if value=\"{{ p.cant }}\" hint-placeholder-val=\"{{ false }}\"><a href=\"{{ hrefCheckout }}\" class=\"btn {{ p.btnCls }}\" style=\"width: 100%; color: var(--tx);\">Buy Credits</a></sc-if>\n</div>\n</sc-for>\n</div>\n</sc-if>\n\n<sc-if value=\"{{ mob }}\" hint-placeholder-val=\"{{ false }}\">\n<div class=\"hs\" style=\"margin: 0 -16px; padding: 8px 16px 8px; scroll-padding: 0 16px; gap: 14px;\" aria-label=\"Packs\">\n<sc-for list=\"{{ packs }}\" as=\"p\" hint-placeholder-count=\"5\">\n<button type=\"button\" onClick=\"{{ p.pick }}\" aria-label=\"{{ p.name }}, {{ p.priceTxt }} credits\" aria-pressed=\"{{ p.on }}\" style=\"all: unset; box-sizing: border-box; cursor: pointer; flex: none; scroll-snap-align: center; width: 156px; display: flex; flex-direction: column; gap: 8px; transform: {{ p.lift }}; transition: transform .2s;\">\n<span style=\"display: block; border-radius: 10px; box-shadow: {{ p.ring }};\"><dc-import name=\"PackCover\" label=\"{{ p.short }}\" pack=\"{{ p.id }}\" size=\"sm\" hint-size=\"150px,210px\"></dc-import></span>\n<span class=\"mono\" style=\"text-align: center; font-size: 12.5px; color: {{ p.priceInk }};\">{{ p.priceTxt }}</span>\n</button>\n</sc-for>\n</div>\n<div style=\"display: flex; justify-content: center; gap: 6px; margin: 8px 0 18px;\" aria-hidden=\"true\"><sc-for list=\"{{ packs }}\" as=\"p\" hint-placeholder-count=\"5\"><i style=\"width: {{ p.dotW }}; height: 6px; border-radius: 3px; background: {{ p.dot }};\"></i></sc-for></div>\n<div style=\"display: flex; justify-content: space-between; align-items: baseline; gap: 12px;\"><b style=\"font-weight: 600; font-size: 18px;\">{{ sel.name }}</b><span class=\"mono\" style=\"color: var(--mu); font-size: 13px;\">{{ sel.usd }}</span></div>\n<p style=\"color: var(--mu); font-size: 13.5px; margin: 4px 0 0;\">{{ sel.tag }}</p>\n</sc-if>\n\n<div style=\"display: flex; flex-wrap: wrap; gap: 32px 40px; margin-top: {{ oddsTop }}; padding-top: {{ oddsPadT }}; border-top: {{ oddsLine }};\">\n<div style=\"flex: 1 1 340px; min-width: 0;\">\n<div style=\"display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; margin-bottom: 6px;\"><h3 style=\"font-size: 16px; font-weight: 600; margin: 0;\">{{ oddsTitle }}</h3><span style=\"color: var(--mu); font-size: 13px;\">{{ sel.guarantee }}</span></div>\n<p style=\"color: var(--mu); font-size: 13px; margin: 0 0 16px;\">The chance for each of the three cards. Every card is drawn on its own.</p>\n<div style=\"display: flex; flex-direction: column; gap: 11px;\">\n<sc-for list=\"{{ sel.odds }}\" as=\"o\" hint-placeholder-count=\"6\">\n<div style=\"display: grid; grid-template-columns: 92px minmax(0, 1fr) 58px; gap: 12px; align-items: center;\">\n<span style=\"display: flex; align-items: center; gap: 8px; font-size: 13.5px;\"><i style=\"width: 8px; height: 8px; border-radius: 50%; background: {{ o.color }};\"></i>{{ o.r }}</span>\n<div class=\"bar\"><div style=\"height: 100%; width: {{ o.w }}; background: {{ o.color }};\"></div></div>\n<span class=\"mono\" style=\"text-align: right; font-size: 13px; color: {{ o.txt }};\">{{ o.pct }}</span>\n</div>\n</sc-for>\n</div>\n</div>\n<div style=\"flex: 1 1 460px; min-width: 0;\">\n<h3 style=\"font-size: 16px; font-weight: 600; margin: 0 0 6px;\">What Can Drop</h3>\n<p style=\"color: var(--mu); font-size: 13px; margin: 0 0 16px;\">A few of the {{ cardTotal }} cards. The cards you open are kept in your Binder.</p>\n<sc-if value=\"{{ desk }}\" hint-placeholder-val=\"{{ true }}\"><div style=\"display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px;\"><sc-for list=\"{{ drops }}\" as=\"c\" hint-placeholder-count=\"3\"><dc-import name=\"PackCard\" card=\"{{ c }}\" size=\"md\" hint-size=\"100%,300px\"></dc-import></sc-for></div></sc-if>\n<sc-if value=\"{{ mob }}\" hint-placeholder-val=\"{{ false }}\"><div class=\"hs\" onScroll=\"{{ dropScroll }}\" style=\"margin: 0 -16px; padding: 0 16px 6px; scroll-padding: 0 16px;\"><sc-for list=\"{{ drops }}\" as=\"c\" hint-placeholder-count=\"3\"><div style=\"flex: none; width: 200px; scroll-snap-align: start;\"><dc-import name=\"PackCard\" card=\"{{ c }}\" size=\"sm\" hint-size=\"200px,280px\"></dc-import></div></sc-for></div><div style=\"display: flex; justify-content: center; gap: 6px; margin-top: 10px;\" aria-hidden=\"true\"><sc-for list=\"{{ dropDots }}\" as=\"d\" hint-placeholder-count=\"3\"><i style=\"width: {{ d.w }}; height: 6px; border-radius: 3px; background: {{ d.c }}; transition: width .2s;\"></i></sc-for></div></sc-if>\n</div>\n</div>\n</section>\n</sc-if>\n\n<sc-if value=\"{{ vCredits }}\" hint-placeholder-val=\"{{ false }}\">\n<section style=\"padding-top: {{ secTop }}; display: flex; flex-wrap: wrap; gap: 32px 40px;\">\n<div style=\"flex: 2 1 480px; min-width: 0;\">\n<h3 style=\"font-size: 16px; font-weight: 600; margin: 0 0 6px;\">Buy Credits</h3>\n<p style=\"color: var(--mu); font-size: 13px; margin: 0 0 16px;\">{{ buyNote }}</p>\n<div style=\"display: grid; grid-template-columns: repeat({{ bundleCols }}, minmax(0, 1fr)); gap: 12px;\">\n<sc-for list=\"{{ bundles }}\" as=\"b\" hint-placeholder-count=\"4\">\n<button type=\"button\" onClick=\"{{ b.pick }}\" aria-pressed=\"{{ b.on }}\" style=\"all: unset; box-sizing: border-box; cursor: pointer; border: 1.5px solid {{ b.border }}; border-radius: 12px; background: {{ b.bg }}; padding: 16px; display: flex; flex-direction: column; gap: 4px; min-height: 132px;\">\n<span style=\"font-size: 11.5px; color: var(--sky); font-weight: 600; min-height: 16px;\">{{ b.badge }}</span>\n<b class=\"mono\" style=\"font-size: 22px; font-weight: 500;\">{{ b.creditsTxt }}</b>\n<span style=\"color: var(--mu); font-size: 12.5px;\">credits{{ b.bonusTxt }}</span>\n<b style=\"font-weight: 600; font-size: 16px; margin-top: auto;\">{{ b.price }}</b>\n</button>\n</sc-for>\n</div>\n<sc-if value=\"{{ desk }}\" hint-placeholder-val=\"{{ true }}\"><div style=\"display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-top: 18px;\"><a href=\"{{ hrefBundle }}\" class=\"btn pri\" style=\"color: var(--bg);\">Continue to Checkout · {{ bundlePrice }}</a><span style=\"color: var(--mu); font-size: 13px;\">{{ bundleCredits }} credits, added the moment you pay.</span></div></sc-if>\n</div>\n<div style=\"flex: 1 1 300px; min-width: 0; border: 1px solid var(--ln); border-radius: 12px; padding: 18px; background: var(--p1); align-self: flex-start;\">\n<h3 style=\"font-size: 15px; font-weight: 600; margin: 0 0 6px;\">How Credits Work</h3>\n<p style=\"color: var(--mu); font-size: 13px; margin: 0 0 14px;\">One balance for packs and rewards. Credits never expire.</p>\n<sc-for list=\"{{ howRows }}\" as=\"r\"><div style=\"display: flex; justify-content: space-between; gap: 12px; font-size: 13.5px; padding: 10px 0; border-top: 1px solid var(--ln);\"><span style=\"color: var(--mu);\">{{ r.k }}</span><b class=\"mono\" style=\"font-weight: 500; text-align: right;\">{{ r.v }}</b></div></sc-for>\n<a href=\"{{ hrefRewards }}\" class=\"btn bsec\" style=\"width: 100%; margin-top: 8px;\">Spend Credits on Rewards</a>\n</div>\n</section>\n</sc-if>\n\n<sc-if value=\"{{ vHist }}\" hint-placeholder-val=\"{{ false }}\">\n<section style=\"padding-top: {{ secTop }};\">\n<sc-if value=\"{{ desk }}\" hint-placeholder-val=\"{{ true }}\">\n<div style=\"overflow-x: auto; border: 1px solid var(--ln); border-radius: 10px;\">\n<table><thead><tr><th scope=\"col\">Date</th><th scope=\"col\">What</th><th scope=\"col\">Details</th><th scope=\"col\" style=\"text-align: right;\">Credits</th></tr></thead>\n<tbody><sc-for list=\"{{ hist }}\" as=\"h\" hint-placeholder-count=\"6\"><tr><td style=\"color: var(--mu);\">{{ h.d }}</td><td><b style=\"font-weight: 500;\">{{ h.what }}</b></td><td style=\"color: var(--t2);\">{{ h.det }}</td><td class=\"mono\" style=\"text-align: right; color: {{ h.color }};\">{{ h.amt }}</td></tr></sc-for></tbody>\n</table>\n</div>\n</sc-if>\n<sc-if value=\"{{ mob }}\" hint-placeholder-val=\"{{ false }}\">\n<ul style=\"list-style: none; margin: 0; padding: 0; border: 1px solid var(--ln); border-radius: 12px; overflow: hidden;\">\n<sc-for list=\"{{ hist }}\" as=\"h\" hint-placeholder-count=\"6\"><li style=\"display: flex; gap: 12px; padding: 14px 16px; border-top: {{ h.top }};\"><div style=\"flex: 1; min-width: 0;\"><b style=\"font-weight: 600; display: block;\">{{ h.what }}</b><span style=\"color: var(--mu); font-size: 12.5px; line-height: 1.4; display: block;\">{{ h.det }}</span></div><div style=\"text-align: right; flex: none;\"><b class=\"mono\" style=\"font-weight: 500; color: {{ h.color }};\">{{ h.amt }}</b><div style=\"color: var(--mu); font-size: 12px;\">{{ h.d }}</div></div></li></sc-for>\n</ul>\n</sc-if>\n<sc-if value=\"{{ hpShow }}\" hint-placeholder-val=\"{{ false }}\"><div class=\"jpg pkpg\"><span>{{ hpRange }}</span><span class=\"r\"><button type=\"button\" class=\"ib\" aria-label=\"Previous page\" onClick=\"{{ hpPrev }}\" disabled=\"{{ hpAtStart }}\"><svg viewBox=\"0 0 24 24\" width=\"14\" height=\"14\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.75\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M15 18l-6-6 6-6\"/></svg></button><em>{{ hpOf }}</em><button type=\"button\" class=\"ib\" aria-label=\"Next page\" onClick=\"{{ hpNext }}\" disabled=\"{{ hpAtEnd }}\"><svg viewBox=\"0 0 24 24\" width=\"14\" height=\"14\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.75\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\" style=\"transform: scaleX(-1);\"><path d=\"M15 18l-6-6 6-6\"/></svg></button></span></div></sc-if>\n</section>\n</sc-if>";
  // the pack opening and the use-card sheet, over any view
  const PK_OVER = "<sc-if value=\"{{ mobBar }}\" hint-placeholder-val=\"{{ false }}\">\n<div data-fs-overlay=\"bar\" style=\"position: fixed; left: 0; right: 0; bottom: 72px; z-index: 20; background: var(--p1); border-top: 1px solid var(--ln); padding: 12px 20px 12px; display: flex; align-items: center; gap: 12px;\">\n<div style=\"flex: 1; min-width: 0;\"><b style=\"font-weight: 600; display: block; font-size: 14px;\">{{ barTitle }}</b><span class=\"mono\" style=\"color: var(--mu); font-size: 12.5px;\">{{ barSub }}</span></div>\n<sc-if value=\"{{ barIsLink }}\" hint-placeholder-val=\"{{ false }}\"><a href=\"{{ hrefBar }}\" class=\"btn pri\" style=\"color: var(--bg); height: 48px;\">{{ barBtn }}</a></sc-if>\n<sc-if value=\"{{ barIsBtn }}\" hint-placeholder-val=\"{{ true }}\"><button type=\"button\" class=\"btn pri\" onClick=\"{{ barGo }}\" style=\"height: 48px;\">{{ barBtn }}</button></sc-if>\n</div>\n</sc-if>\n\n<sc-if value=\"{{ opening }}\" hint-placeholder-val=\"{{ false }}\">\n<div class=\"pko {{ pkoCls }}\" role=\"dialog\" aria-modal=\"true\" aria-label=\"Open {{ op.name }}\" onClick=\"{{ skip }}\" style=\"--pg: {{ op.glow }}; --pi: {{ op.ink }}; background: radial-gradient(80% 60% at 50% 40%, {{ op.glow }}, transparent 70%), #050507; padding: 24px 0; z-index: 10050;\">\n<button type=\"button\" class=\"pko-x\" onClick=\"{{ closeOpen }}\" aria-label=\"Close\"><svg width=\"20\" height=\"20\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" aria-hidden=\"true\"><path d=\"M6 6l12 12M18 6L6 18\"></path></svg></button>\n<div class=\"pko-top\" aria-live=\"polite\">{{ topLine }}</div>\n<div class=\"pko-stage\" style=\"min-height: {{ stageH }};\">\n<sc-if value=\"{{ stScene }}\" hint-placeholder-val=\"{{ true }}\">\n<div id=\"pko-scene\" class=\"pko-scene\" style=\"width: {{ tearW }};\">\n<span class=\"pko-beam\" aria-hidden=\"true\"></span><span class=\"pko-burst\" aria-hidden=\"true\"></span><span class=\"pko-sparks\" aria-hidden=\"true\"><i style=\"--x: -118px; --y: -96px; --d: 0s; --s: 1.1; --t: 0.9s;\"></i><i style=\"--x: -74px; --y: -168px; --d: 0.05s; --s: 0.8; --t: 1s;\"></i><i style=\"--x: -36px; --y: -118px; --d: 0.02s; --s: 1.3; --t: 0.85s;\"></i><i style=\"--x: -12px; --y: -196px; --d: 0.1s; --s: 0.9; --t: 1.05s;\"></i><i style=\"--x: 22px; --y: -140px; --d: 0s; --s: 1.2; --t: 0.9s;\"></i><i style=\"--x: 58px; --y: -182px; --d: 0.07s; --s: 0.8; --t: 1s;\"></i><i style=\"--x: 92px; --y: -112px; --d: 0.03s; --s: 1.1; --t: 0.85s;\"></i><i style=\"--x: 126px; --y: -150px; --d: 0.09s; --s: 0.7; --t: 0.95s;\"></i><i style=\"--x: -150px; --y: -40px; --d: 0.12s; --s: 0.7; --t: 0.8s;\"></i><i style=\"--x: 148px; --y: -52px; --d: 0.14s; --s: 0.8; --t: 0.8s;\"></i></span>\n<div class=\"pko-float\">\n<button type=\"button\" class=\"pko-pack\" onClick=\"{{ tear }}\" aria-label=\"Tear open {{ op.name }}\" disabled=\"{{ cantTear }}\">\n<span class=\"pko-body\"><dc-import name=\"PackCover\" label=\"{{ op.short }}\" pack=\"{{ op.id }}\" size=\"lg\" hint-size=\"100%,330px\"></dc-import></span>\n<span class=\"pko-strip\" aria-hidden=\"true\"><dc-import name=\"PackCover\" label=\"{{ op.short }}\" pack=\"{{ op.id }}\" size=\"lg\" hint-size=\"100%,330px\"></dc-import></span>\n<span class=\"pko-swipe\" aria-hidden=\"true\"></span>\n</button>\n</div>\n</div>\n</sc-if>\n<sc-if value=\"{{ stCards }}\" hint-placeholder-val=\"{{ false }}\">\n<div id=\"pko-cards\" class=\"pko-cards {{ revealCls }}\" style=\"{{ revealStyle }}\">\n<sc-for list=\"{{ reveal }}\" as=\"c\" hint-placeholder-count=\"3\">\n<button type=\"button\" id=\"{{ c.eid }}\" class=\"flip pko-card {{ c.fxCls }}\" onClick=\"{{ c.flip }}\" aria-label=\"{{ c.label }}\" aria-busy=\"{{ c.busy }}\" style=\"width: {{ revealW }}; {{ c.vars }}\">\n<span class=\"pko-aura\" aria-hidden=\"true\"></span>\n<span class=\"pko-tag {{ c.tagCls }}\">{{ c.tag }}</span>\n<div class=\"in {{ c.onCls }}\">\n<div class=\"fc\"><dc-import name=\"PackCard\" back=\"{{ true }}\" art=\"{{ backArt }}\" pack=\"{{ op.id }}\" size=\"{{ revealSize }}\" hint-size=\"100%,330px\"></dc-import></div>\n<sc-if value=\"{{ c.shown }}\" hint-placeholder-val=\"{{ false }}\"><div class=\"fc bk\"><dc-import name=\"PackCard\" card=\"{{ c.face }}\" size=\"{{ revealSize }}\" hint-size=\"100%,330px\"></dc-import><span class=\"pko-shine\" aria-hidden=\"true\"></span></div></sc-if>\n</div>\n</button>\n</sc-for>\n</div>\n</sc-if>\n</div>\n<sc-if value=\"{{ mob }}\" hint-placeholder-val=\"{{ false }}\"><div class=\"pko-dots\" aria-hidden=\"true\"><sc-if value=\"{{ stReveal }}\" hint-placeholder-val=\"{{ false }}\"><sc-for list=\"{{ reveal }}\" as=\"c\" hint-placeholder-count=\"3\"><i style=\"background: {{ c.dot }};\"></i></sc-for></sc-if></div></sc-if>\n<div class=\"pko-below\" style=\"min-height: {{ belowH }};\">\n<sc-if value=\"{{ stTear }}\" hint-placeholder-val=\"{{ true }}\">\n<div class=\"pko-hint\"><b>{{ hintMain }}</b><span>{{ hintSub }}</span></div>\n<div class=\"pko-acts\"><button type=\"button\" class=\"btn lite\" onClick=\"{{ tear }}\" disabled=\"{{ cantTear }}\" style=\"padding: 0 28px; height: 50px;\">{{ tearBtn }}</button></div>\n</sc-if>\n<sc-if value=\"{{ stAnim }}\" hint-placeholder-val=\"{{ false }}\">\n<div class=\"pko-acts\"><button type=\"button\" class=\"btn ghost\" onClick=\"{{ skip }}\">Skip</button></div>\n</sc-if>\n<sc-if value=\"{{ stReveal }}\" hint-placeholder-val=\"{{ false }}\">\n<sc-if value=\"{{ allFlipped }}\" hint-placeholder-val=\"{{ false }}\"><p class=\"pko-sum\" role=\"status\">{{ sumTxt }}</p></sc-if>\n<div class=\"pko-acts\">\n<sc-if value=\"{{ allFlipped }}\" hint-placeholder-val=\"{{ false }}\"><button type=\"button\" class=\"btn lite\" onClick=\"{{ toCollection }}\">Done</button><sc-if value=\"{{ againBtn }}\" hint-placeholder-val=\"{{ true }}\"><button type=\"button\" class=\"btn line\" onClick=\"{{ again }}\">{{ againTxt }}</button></sc-if><sc-if value=\"{{ againLink }}\" hint-placeholder-val=\"{{ false }}\"><a href=\"{{ hrefCheckout }}\" class=\"btn line\" style=\"color: #F4F2F1;\">Buy More Credits</a></sc-if></sc-if>\n<sc-if value=\"{{ notAllFlipped }}\" hint-placeholder-val=\"{{ true }}\"><button type=\"button\" class=\"btn line\" onClick=\"{{ flipAll }}\" disabled=\"{{ flipBusy }}\">Flip All</button></sc-if>\n</div>\n<p class=\"pko-err\" role=\"alert\">{{ revErr }}</p>\n</sc-if>\n</div>\n<sc-if value=\"{{ edgeOn }}\" hint-placeholder-val=\"{{ false }}\"><span class=\"pko-edge\" aria-hidden=\"true\" style=\"--rc: {{ edge }};\"></span></sc-if>\n</div>\n</sc-if>\n\n<sc-if value=\"{{ using }}\" hint-placeholder-val=\"{{ false }}\">\n<div role=\"dialog\" aria-modal=\"true\" aria-label=\"Use {{ uc.name }}\" style=\"position: fixed; inset: 0; background: var(--ov); display: flex; justify-content: {{ sheetJustify }}; align-items: {{ sheetAlign }}; z-index: 10050;\">\n<div style=\"width: 100%; max-width: {{ sheetMaxW }}; max-height: {{ sheetMaxH }}; height: {{ sheetH }}; overflow: auto; background: var(--p1); border-left: {{ sheetLine }}; border-radius: {{ sheetRadius }}; padding: 20px 20px 28px; display: flex; flex-direction: column; gap: 16px;\">\n<sc-if value=\"{{ mob }}\" hint-placeholder-val=\"{{ false }}\"><span aria-hidden=\"true\" style=\"width: 40px; height: 4px; border-radius: 2px; background: var(--ln); align-self: center; margin-top: -6px;\"></span></sc-if>\n<div style=\"display: flex; align-items: center; justify-content: space-between;\"><h3 style=\"font-size: 18px; font-weight: 600; margin: 0;\">Use This Card</h3><button type=\"button\" class=\"btn\" onClick=\"{{ closeUse }}\" aria-label=\"Close\" style=\"width: 44px; height: 44px; padding: 0; border-radius: 50%;\"><svg width=\"18\" height=\"18\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" aria-hidden=\"true\"><path d=\"M6 6l12 12M18 6L6 18\"></path></svg></button></div>\n<div style=\"width: {{ useCardW }}; align-self: center;\"><dc-import name=\"PackCard\" card=\"{{ uc }}\" size=\"md\" hint-size=\"100%,300px\"></dc-import></div>\n<sc-if value=\"{{ ucUsed }}\" hint-placeholder-val=\"{{ false }}\"><p style=\"margin: 0; color: var(--mu); text-align: center;\">Used on {{ uc.usedOn }}.</p></sc-if>\n<sc-if value=\"{{ ucNone }}\" hint-placeholder-val=\"{{ false }}\">\n<p style=\"margin: 0; color: var(--mu); text-align: center;\">{{ ucWhy }}</p>\n<button type=\"button\" class=\"btn pri\" onClick=\"{{ closeUse }}\" style=\"height: 50px; flex: none;\">Keep It for Later</button>\n</sc-if>\n<sc-if value=\"{{ ucGo }}\" hint-placeholder-val=\"{{ true }}\">\n<div>\n<b style=\"font-weight: 600;\">{{ ucAsk }}</b>\n<p style=\"color: var(--mu); font-size: 13px; margin: 4px 0 12px;\">{{ ucHint }}</p>\n<div style=\"display: flex; flex-direction: column; gap: 8px;\">\n<sc-for list=\"{{ targets }}\" as=\"a\" hint-placeholder-count=\"3\">\n<button type=\"button\" class=\"acc\" onClick=\"{{ a.pick }}\" aria-pressed=\"{{ a.on }}\" style=\"border-color: {{ a.border }}; opacity: {{ a.fade }};\" disabled=\"{{ a.off }}\">\n<span style=\"width: 20px; height: 20px; border-radius: 50%; border: 2px solid {{ a.dot }}; display: inline-flex; align-items: center; justify-content: center; flex: none;\"><i style=\"width: 9px; height: 9px; border-radius: 50%; background: {{ a.fill }};\"></i></span>\n<span style=\"flex: 1; min-width: 0;\"><b style=\"font-weight: 600; display: block;\">{{ a.id }}</b><span style=\"color: var(--mu); font-size: 12.5px;\">{{ a.det }}</span></span>\n<span style=\"font-size: 12px; color: var(--mu);\">{{ a.note }}</span>\n</button>\n</sc-for>\n</div>\n</div>\n<div style=\"border: 1px solid var(--ln); border-radius: 8px; padding: 12px 14px; font-size: 13px; color: var(--t2);\">{{ ucEffect }}</div>\n<sc-if value=\"{{ ucReady }}\"><button type=\"button\" class=\"btn pri\" onClick=\"{{ applyCard }}\" disabled=\"{{ cantApply }}\" style=\"height: 50px; flex: none;\">{{ applyTxt }}</button></sc-if><sc-if value=\"{{ useErr }}\"><p role=\"alert\" style=\"margin: 0; color: var(--no); font-size: 13.5px; text-align: center;\">{{ useErr }}</p></sc-if>\n<p style=\"color: var(--mu); font-size: 12.5px; margin: 0; text-align: center;\">{{ ucFoot }}</p>\n</sc-if>\n<sc-if value=\"{{ applied }}\" hint-placeholder-val=\"{{ false }}\"><p role=\"status\" style=\"margin: 0; color: var(--ok); font-weight: 600; text-align: center;\">{{ appliedTxt }}</p><div style=\"display: flex; gap: 10px; justify-content: center; flex-wrap: wrap;\"><sc-if value=\"{{ appliedAcct }}\" hint-placeholder-val=\"{{ false }}\"><a class=\"btn\" href=\"{{ appliedHref }}\">Go to Account</a></sc-if><button type=\"button\" class=\"btn pri\" onClick=\"{{ closeUse }}\">Done</button></div></sc-if>\n</div>\n</div>\n</sc-if>";
  const PKON = () => FLAG('packs') && !!FS.PACKS;
  const PKS = { tab: (KEEP.pk && KEEP.pk.tab) || (new URLSearchParams(location.search).get('tab')) || 'binder', bf: (KEEP.pk && KEEP.pk.bf) || 'all', dlg: null, tur: '', pick: null, pickFor: '', eqBusy: null, eqErr: '', sel: null, open: null, stage: 'tear', flipped: [], wait: [], fx: [], dl: [], edge: '', revErr: '', cur: [], packUid: null, tok: 0, useId: null, target: null, justApplied: '', useErr: '', busy: false, bundle: null, dropIdx: 0 };
  // ?tab=col (the old Collection tab, still linked from search) is the binder
  if (!['binder', 'shop', 'credits', 'hist'].includes(PKS.tab)) PKS.tab = 'binder';
  let PKF = [];
  const pkSet = (o) => { Object.assign(PKS, o); if (o && o.tab) { try { const q = new URLSearchParams(location.search); q.set('tab', PKS.tab); history.replaceState(history.state, '', location.pathname + '?' + q + location.hash); } catch (e) { } } render(); };
  async function pkReload() { try { FS.PACKS = await API('/api/packs'); S.pts = FS.PACKS.bal; ME.pts = FS.PACKS.bal; } catch (e) { /* keep what we have */ } render(); }
  // Closing the use-card sheet (the X, the backdrop or Escape): reload what changed, and the dashboard too after a card went on an account
  function pkCloseUse() { const c = PKS.useId != null && FS.PACKS ? FS.PACKS.own.find((x) => x.uid === PKS.useId) : null; const fresh = PKS.newAcct || (c && c.st !== 'ready' && ['failed', 'eval', 'funded', 'any'].includes(c.on)); pkSet({ useId: null, target: null, justApplied: '', useErr: '' }); if (fresh) { PKS.newAcct = false; window.__FSrefresh(keep({ pk: { tab: PKS.tab, bf: PKS.bf } })); /* stay on the tab and filter the trader was on */ } else pkReload(); }
  // Older history rows, a page at a time
  async function pkOlder() { const D = FS.PACKS; if (!D || PKS.histBusy || !D.hist.length) return; PKS.histBusy = true; render();
    try { const r = await API('/api/packs/history?before=' + D.hist[D.hist.length - 1].id); if (FS.PACKS === D) { D.hist = D.hist.concat(r.rows); D.histMore = r.more; } } catch (e) { toast(e.message); } PKS.histBusy = false; render(); }
  // The pack-opening motion (the same code as the design page): PKO.pkoAnim('run' | 'skip' | 'stop' | 'bind' | 'busy')
  const PKO = {
  // Pack opening motion, shared word for word by the design page and the live app. No state of its own beyond window.__pko.
  // 'bind': drag across the top seal to peel it (once per document). 'run': tear, burst, cards rise and deal, then done().
  // 'stop': drop everything (overlay closed). 'skip': jump to the end. 'busy': is a sequence playing.
  pkoAnim(op, el, done) {
    const W = window; const X = W.__pko || (W.__pko = { anims: [], run: 0, eat: 0 });
    const calm = () => !!(W.matchMedia && W.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const PEEL = 260; const FALL = 900; // the peel is the first part of one strip animation, so a drag can scrub it
    const strip = (root) => { const s = root.querySelector('.pko-strip .pv'); if (!s || !s.animate) return null; if (X.peel && X.peelEl === s) return X.peel;
      X.peel = s.animate([{ transform: 'rotate(0deg)', opacity: 1, offset: 0 }, { transform: 'rotate(-15deg)', opacity: 1, offset: PEEL / FALL, easing: 'cubic-bezier(.3,0,.7,1)' }, { transform: 'translate(-6%,-9%) rotate(-27deg)', opacity: 1, offset: 0.46, easing: 'cubic-bezier(.4,0,1,1)' }, { transform: 'translate(-42%,150%) rotate(-128deg)', opacity: 0, offset: 1 }], { duration: FALL, fill: 'both' });
      X.peel.pause(); X.peelEl = s; return X.peel; };
    const clear = () => { clearTimeout(X.timer); X.anims.forEach((a) => { try { a.cancel(); } catch (e) { /* gone */ } }); X.anims = []; if (X.peel) { try { X.peel.cancel(); } catch (e) { /* gone */ } } X.peel = null; X.peelEl = null; };
    if (op === 'busy') return !!X.run;
    if (op === 'stop') { X.run = 0; X.done = null; clear(); return; }
    // after the page has drawn the dealt cards, let go of the finished animations
    const tidy = () => W.requestAnimationFrame(() => W.requestAnimationFrame(() => { if (!X.run) clear(); }));
    if (op === 'skip') { if (!X.run || Date.now() - X.t0 < 250) return false; const d = X.done; X.done = null; X.run = 0; clearTimeout(X.timer); if (d) d(); tidy(); return true; }
    if (op === 'bind') {
      if (X.bound) return; X.bound = true; const D = document;
      // a click that only ends a drag is not a second press
      D.addEventListener('click', (ev) => { if (X.eat && Date.now() < X.eat) { X.eat = 0; ev.stopPropagation(); ev.preventDefault(); } }, true);
      D.addEventListener('pointerdown', (ev) => {
        const pack = ev.target && ev.target.closest ? ev.target.closest('.pko-pack') : null; const root = pack && pack.closest('.pko'); X.eat = 0;
        if (!pack || pack.disabled || !root || root.classList.contains('go') || calm() || (ev.button != null && ev.button > 0)) return;
        const x0 = ev.clientX; const w = pack.getBoundingClientRect().width || 200; let dragged = false; let fired = false;
        const move = (e) => { const dx = Math.abs(e.clientX - x0); if (!dragged && dx < 7) return; dragged = true; root.classList.add('torn'); const a = strip(root); const p = Math.min(1, dx / (w * 0.55)); if (a) a.currentTime = p * PEEL;
          if (p >= 1 && !fired) { fired = true; end(); pack.click(); X.eat = Date.now() + 700; } };
        const up = () => { end(); if (!dragged || fired) return; X.eat = Date.now() + 350; const a = X.peel; if (!a) { root.classList.remove('torn'); return; }
          const back = () => { if (!root.classList.contains('go')) { root.classList.remove('torn'); if (X.peel === a) { a.cancel(); X.peel = null; X.peelEl = null; } } };
          try { a.playbackRate = -1.6; a.play(); a.onfinish = back; } catch (e) { back(); } };
        const end = () => { D.removeEventListener('pointermove', move); D.removeEventListener('pointerup', up); D.removeEventListener('pointercancel', up); };
        D.addEventListener('pointermove', move); D.addEventListener('pointerup', up); D.addEventListener('pointercancel', up);
      });
      return;
    }
    if (op !== 'run') return;
    // ---- the sequence: about 1.9s from the tear to three dealt cards
    const run = (X.run = (X.run || 0) + 1 + Math.floor(Math.random() * 1e6)); const t0 = (X.t0 = Date.now()); X.done = done; const still = () => X.run === run;
    const finish = () => { if (!still()) return; X.run = 0; const d = X.done; X.done = null; if (d) d(); tidy(); };
    const live = () => (el && el.isConnected ? el : document.querySelector('.pko'));
    const quiet = calm(); let root = live(); if (!root) { finish(); return; }
    X.anims.forEach((a) => { try { a.cancel(); } catch (e) { /* gone */ } }); X.anims = [];
    if (!quiet) { root.classList.add('torn', 'go'); const a = strip(root); if (a) { a.onfinish = null; a.playbackRate = 1; a.play(); } }
    let tries = 0;
    const deal = () => {
      if (!still()) return; root = live(); const cards = root ? Array.prototype.slice.call(root.querySelectorAll('.pko-card')) : [];
      if (!root || !cards.length) { if (++tries > 90) finish(); else W.requestAnimationFrame(deal); return; }
      const scene = root.querySelector('.pko-scene'); const row = root.querySelector('.pko-cards'); const late = Date.now() - t0;
      if (!cards[0].animate) { finish(); return; }
      if (quiet) { // reduced motion: the pack fades out, the cards fade in
        if (scene) X.anims.push(scene.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: 'forwards' }));
        cards.forEach((c) => X.anims.push(c.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, delay: 80, fill: 'both' })));
        X.timer = setTimeout(finish, 420); return;
      }
      if (X.peel && X.peelEl && !X.peelEl.isConnected) { X.peel = null; const a = strip(root); if (a) { a.currentTime = Math.min(FALL, late + PEEL * 0.5); a.play(); } }
      // where the pack is, measured in layout units so a zoomed canvas does not matter
      const mid = scene ? scene.offsetLeft + scene.offsetWidth / 2 : (row.offsetLeft + row.offsetWidth / 2); const pw = scene ? scene.offsetWidth : cards[0].offsetWidth;
      const START = 430; const DUR = 1450; const n = cards.length;
      cards.forEach((c, i) => {
        const cx = row.offsetLeft + c.offsetLeft - row.scrollLeft + c.offsetWidth / 2; const dx = mid - cx; const h = c.offsetHeight; const s = (pw * 0.86) / c.offsetWidth; const k = i - (n - 1) / 2;
        const lay = (y, sc, r, x) => `translate3d(${(dx + (x || 0)).toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${sc.toFixed(3)}) rotate(${r}deg)`;
        const out = 0.66 + i * 0.07; // each card leaves the stack a beat after the one before
        X.anims.push(c.animate([
          { transform: lay(h * 0.1 + i * 3, s, 0), opacity: 0, offset: 0, easing: 'cubic-bezier(.2,.8,.2,1)' },
          { transform: lay(h * 0.06 + i * 3, s, 0), opacity: 1, offset: 0.06, easing: 'cubic-bezier(.2,.8,.2,1)' },
          { transform: lay(-h * 0.46 - i * 5, s, k * 2.5), opacity: 1, offset: 0.4, easing: 'cubic-bezier(.4,0,.2,1)' },
          { transform: lay(-h * 0.06 - i * 4, s * 1.06, k * 4, k * 10), opacity: 1, offset: out, easing: 'cubic-bezier(.2,.9,.25,1.12)' },
          { transform: 'translate3d(0,0,0) scale(1) rotate(0deg)', opacity: 1, offset: Math.min(1, out + 0.26) },
          { transform: 'translate3d(0,0,0) scale(1) rotate(0deg)', opacity: 1, offset: 1 }
        ], { duration: DUR, delay: Math.max(0, START - late), fill: 'both' }));
      });
      X.timer = setTimeout(finish, Math.max(0, START - late) + DUR + 20);
    };
    W.requestAnimationFrame(deal);
  }
  };
  PKO.pkoAnim('bind');
  // Opening a pack. The server draws the cards now and keeps them face down: nothing about a card reaches this page until it is flipped.
  // The overlay opens at once with the sealed pack; it can be torn when the server has answered. A pack opened earlier with cards
  // still face down carries on at the reveal step with the same cards.
  async function pkStart(p, paid, uid) {
    if (PKS.busy) return; PKS.dlg = null;
    // spending credits takes a second click: the button first asks to confirm the amount (and forgets after 8 seconds)
    if (paid && PKS.confirm !== p.id) { pkSet({ confirm: p.id }); clearTimeout(PKS._cft); PKS._cft = setTimeout(() => { if (PKS.confirm === p.id && !PKS.busy) pkSet({ confirm: null }); }, 8000); return; }
    PKS.confirm = null; PKS.busy = true; const tok = ++PKS.tok; PKO.pkoAnim('stop');
    pkSet({ open: p.id, stage: 'load', fresh: {}, cur: [], flipped: [], wait: [], fx: [], dl: [], edge: '', revErr: '', packUid: null, flipBusy: false });
    try {
      const r = paid ? await API('/api/packs/buy', { pack: p.id }) : await API('/api/packs/open', { id: uid });
      const D = FS.PACKS; PKS.busy = false; if (!D) return;
      if (paid) { D.bal = r.balance; S.pts = r.balance; ME.pts = r.balance; }
      // until every card is flipped the pack is one of the packs waiting
      D.waiting = D.waiting.filter((w) => w.uid !== r.pack); D.waiting.unshift({ uid: r.pack, id: p.id, name: p.name, pending: true, left: r.left, cards: r.cards });
      if (PKS.tok !== tok || !PKS.open) { render(); return; } // closed while the server was answering: the pack waits
      pkSet({ stage: r.resumed ? 'reveal' : 'tear', cur: r.cards.slice(), flipped: r.cards.map((c) => !!c.revealed), packUid: r.pack });
    } catch (e) { PKS.busy = false; const mine = PKS.tok === tok; if (mine) { PKS.open = null; if (paid) toast(e.message); else PKS.dlg = { k: 'open-fail', uid, id: p.id, msg: e.message }; } else toast(e.message); pkReload(); }
  }
  // Cards the server has just revealed: they are in the collection from now on
  function pkGot(cards, how) {
    const D = FS.PACKS; const cur = PKS.cur.slice(); const f = PKS.flipped.slice(); const fx = PKS.fx.slice(); const dl = PKS.dl.slice(); let k = 0; let edge = PKS.edge;
    const RANK = { Common: 1, Uncommon: 2, Rare: 3, Epic: 4, Legendary: 5, Mythic: 6 };
    cards.forEach((c) => { const i = cur.findIndex((x) => x.uid === c.uid); if (i < 0 || !c.revealed || f[i]) return; cur[i] = c; f[i] = true; const def = D && D.cards.find((x) => x.id === c.id); if (def) { PKS.fresh[c.uid] = !def.found; def.found = true; def.have++; def.spare = Math.max(0, def.have - 1); (D.sets || []).forEach((st) => st.cards.forEach((k) => { if (k.id === c.id) k.owned = true; })); } fx[i] = RANK[c.r] || 1; dl[i] = 0; if (fx[i] === 6) edge = '#FF8A92';
      if (D && !D.own.some((o) => o.uid === c.uid)) { D.own.unshift(Object.assign({}, c, { st: 'ready', usedOn: '' })); if (D.ownN) D.ownN.ready = (D.ownN.ready || 0) + 1; } });
    if (D) { const w = D.waiting.find((x) => x.uid === PKS.packUid); if (w) { w.cards = cur; w.left = f.filter((x) => !x).length; if (!w.left) D.waiting = D.waiting.filter((x) => x !== w); } }
    Object.assign(PKS, { cur, flipped: f, fx, dl, edge });
  }
  const pkWhy = (e) => { const m = String((e && e.message) || '').replace(/\s*(?:\band\b|,)?\s*(Please )?try again\.?$/i, '').trim(); return m ? m + (/[.!?]$/.test(m) ? ' ' : '. ') : ''; };
  async function pkFlip(i) {
    const c = PKS.cur[i]; if (!c || PKS.stage !== 'reveal' || PKS.flipped[i] || PKS.wait[i] || PKS.flipBusy) return; const tok = PKS.tok;
    PKS.wait[i] = true; pkSet({ revErr: '' });
    try { const r = await API('/api/cards/' + c.uid + '/reveal', {}); if (PKS.tok !== tok) return; PKS.wait[i] = false; pkGot([r.card]); render(); }
    catch (e) { if (PKS.tok !== tok) return; PKS.wait[i] = false; pkSet({ revErr: `That card did not turn over. ${pkWhy(e)}Tap it to try again.` }); }
  }
  async function pkFlipAll() {
    if (PKS.stage !== 'reveal' || PKS.flipBusy || PKS.packUid == null) return; const tok = PKS.tok;
    PKS.flipBusy = true; PKS.cur.forEach((c, i) => { if (!PKS.flipped[i]) PKS.wait[i] = true; }); pkSet({ revErr: '' });
    try { const r = await API('/api/packs/' + PKS.packUid + '/reveal', {}); if (PKS.tok !== tok) return; PKS.wait = []; PKS.flipBusy = false; pkGot(r.cards, 'all'); render(); }
    catch (e) { if (PKS.tok !== tok) return; PKS.wait = []; PKS.flipBusy = false; pkSet({ revErr: `The cards did not turn over. ${pkWhy(e)}Try again.` }); }
  }
  // Closing the overlay (the X, Escape, or a button that leaves it): cards not flipped yet stay face down in a waiting pack
  function pkCloseOpen(o) { PKO.pkoAnim('stop'); PKS.tok++; pkSet(Object.assign({ open: null, stage: 'tear', wait: [], flipBusy: false, revErr: '', edge: '' }, o || {})); pkReload(); }
  // ===== The binder: the Launch Season set as the page, with packs waiting, Trade Up and My Look beside it (cards on top on phones) =====
  const PK_RN = ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Mythic'];
  const PK_RK = (r) => 'r' + (Math.max(0, PK_RN.indexOf(r)) + 1);
  const pkPl = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
  const pkStar = (r) => `<svg class="pkstar" viewBox="0 0 24 24" aria-hidden="true" style="color:var(--${PK_RK(r)})"><path fill="currentColor" d="M12 2l3 7h7l-5.5 4.5 2 7.5-6.5-4.5L5.5 21l2-7.5L2 9h7z"/></svg>`;
  const PKI = { x: '<path d="M6 6l12 12M18 6L6 18"/>', lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>', chev: '<path d="M9 6l6 6-6 6"/>', arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>', alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.01"/>' };
  const pkIco = (k, z) => `<svg width="${z || 18}" height="${z || 18}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PKI[k]}</svg>`;
  // a click or change handler inside the page (the delegated listeners below look the number up in PKF)
  const pkOn = (fn) => ` data-pk-click="${PKF.push(fn) - 1}"`;
  const pkCard = (c, size) => window.DCR.COMP.PackCard({ card: c, size: size || 'sm' });
  const pkArt = (id) => window.FSFLAIR.svg(id);
  const pkDlg = (d) => { pkSet({ dlg: d, eqErr: '' }); };

  // What the binder shows: each card with what the trader has of it, and the set's progress
  function pkModel(D) {
    const own = D.own; const set = (D.sets || [])[0] || null; const inSet = set ? new Set(set.cards.map((c) => c.id)) : null; const got = set ? new Set(set.cards.filter((c) => c.owned).map((c) => c.id)) : null;
    const mine = (id) => own.filter((o) => o.id === id);
    const cards = D.cards.map((c) => Object.assign({}, c, { inSet: inSet ? inSet.has(c.id) : true, status: c.t === 'status', isFound: c.found || (got ? got.has(c.id) : false), copies: mine(c.id) }));
    const live = new Set(D.cards.map((c) => c.id));
    const retired = []; own.forEach((o) => { if (live.has(o.id)) return; let r = retired.find((x) => x.id === o.id); if (!r) retired.push(r = Object.assign({}, o, { copies: [], have: 0, gone: true })); r.copies.push(o); if (o.st === 'ready') r.have++; });
    const counted = cards.filter((c) => c.inSet);
    return { set, cards, retired, counted, found: counted.filter((c) => c.isFound).length, total: counted.length, missing: counted.filter((c) => !c.isFound).length, spares: cards.reduce((t, c) => t + (c.spare || 0), 0), status: cards.filter((c) => c.status && c.have > 0).length, statusN: cards.filter((c) => c.status).length };
  }
  // the card ids a trade-up of this rarity can take: every unused copy but the newest of each card, oldest first
  function pkSpares(D, rarity) {
    const out = [];
    D.cards.filter((c) => c.r === rarity && c.t !== 'status').forEach((c) => { const L = D.own.filter((o) => o.id === c.id && o.st === 'ready').map((o) => o.uid).sort((a, b) => a - b); L.pop(); L.forEach((uid) => out.push({ uid, id: c.id })); });
    return out.sort((a, b) => a.uid - b.uid);
  }
  function pkTrade(D) {
    const T = D.tradeUp || {}; const n = T.n || 5; const from = PK_RN.slice(0, Math.max(1, PK_RN.indexOf(T.top || 'Epic')));
    const rows = from.map((r) => ({ r, to: PK_RN[PK_RN.indexOf(r) + 1], list: pkSpares(D, r) }));
    const sel = rows.find((x) => x.r === PKS.tur) || rows.find((x) => x.list.length >= n) || rows[0];
    let pick = [];
    if (sel.list.length >= n) {
      const kept = (PKS.pickFor === sel.r ? PKS.pick || [] : []).map((u) => sel.list.find((s) => s.uid === u)).filter(Boolean);
      pick = kept.length === n ? kept : sel.list.slice(0, n);
    }
    return { on: T.on !== false, n, rows, sel, pick, ready: pick.length === n };
  }
  // tap a picked card: put the next spare that is not picked in its place
  function pkSwap(D, T, i) {
    const rest = T.sel.list.filter((s) => !T.pick.some((p) => p.uid === s.uid));
    if (!rest.length) return toast(`Those are all your spare ${T.sel.r} cards.`);
    const next = rest.find((s) => s.id !== T.pick[i].id) || rest[0]; const ids = T.pick.map((p) => p.uid); ids[i] = next.uid;
    // the one taken out goes to the back of the line
    pkSet({ pick: ids, pickFor: T.sel.r });
  }
  async function pkTradeUp(cards, rarity) {
    if (PKS.busy) return; const D = FS.PACKS; PKS.busy = true; pkSet({ dlg: { k: 'tu-confirm', cards, rarity } });
    try {
      const r = await API('/api/packs/tradeup', { cards });
      const def = D.cards.find((c) => c.id === r.card.id); const had = !!(def && def.found);
      try { FS.PACKS = await API('/api/packs'); } catch (e) { /* the result still shows; the page reloads on close */ }
      PKS.busy = false; PKS.pick = null; pkSet({ dlg: { k: 'tu-result', card: Object.assign({}, def, r.card), had } });
    } catch (e) { PKS.busy = false; pkSet({ dlg: { k: 'tu-error', cards, rarity, msg: e.message } }); pkReload(); }
  }
  // My Look: put a status item in its slot (uid), or empty the slot (uid null). Nothing changes on screen until the server has saved it.
  async function pkEquip(slot, uid) {
    const D = FS.PACKS; const S0 = D.status || {}; const now = (S0.equipped || {})[slot]; if (PKS.eqBusy || (!uid && !now)) return;
    PKS.eqBusy = slot; pkSet({ eqErr: '' });
    try {
      await API('/api/cards/' + (uid || now.uid) + '/equip', { on: !!uid });
      const eq = Object.assign({}, S0.equipped || {}); const item = uid ? (S0.owned || []).find((o) => o.uid === uid) : null;
      if (item) eq[slot] = item; else delete eq[slot];
      S0.equipped = eq; (S0.owned || []).forEach((o) => { if (o.slot === slot) o.equipped = o.uid === uid; }); D.status = S0;
      ME.flair = Object.assign({}, ME.flair || {}, { [slot]: item || undefined });
      PKS.eqBusy = null; render();
    } catch (e) {
      PKS.eqBusy = null; const WORD = { cardBack: 'card back', badge: 'badge', frame: 'leaderboard frame', foil: 'trophy' };
      pkSet({ eqErr: `That didn't save. Your ${WORD[slot] || 'item'} is unchanged. ${pkWhy(e)}`.trim(), eqSlot: slot });
    }
  }

  // ---- pieces
  function pkMiss(c) { return `<div class="miss" style="border-color:var(--${PK_RK(c.r)})">${pkStar(c.r)}<span class="mn">${esc(c.name)}</span><span class="ms">Not Found Yet</span></div>`; }
  function pkSlot(c, D, picks, retired) {
    const eq = (D.status && D.status.equipped) || {}; const ready = c.copies.filter((o) => o.st === 'ready').length;
    const found = retired || c.isFound;
    let cap; let art;
    if (!found) { art = pkMiss(c); cap = '<span class="cap">&nbsp;</span>'; }
    else {
      art = pkCard(c);
      if (retired && c.id === 'mcash') cap = ready ? `<span class="pill ok">Ready</span><span class="kd">${esc(c.kind)}</span>` : `<span class="pill n">${c.copies.some((o) => o.st === 'used') ? 'Used' : 'Expired'}</span>`;
      else if (retired) cap = '<span class="pill n">Retired</span>' + (ready ? '' : '<span class="kd">Used</span>');
      else if (c.status && c.have > 0) { const on = eq[c.slot] && eq[c.slot].id === c.id; cap = on ? `<span class="pill sk">${c.slot === 'foil' ? 'On Profile' : 'Equipped'}</span>` : c.slot === 'role' ? '<span class="pill ok">Yours</span>' : '<span class="pill n">Equip</span>'; }
      else if (ready) cap = `<span class="pill ok">Ready</span><span class="kd">${esc(c.kind)}</span>`;
      else cap = `<span class="pill n">${c.copies.some((o) => o.st === 'used') ? 'Used' : c.copies.some((o) => o.st === 'traded') ? 'Traded In' : 'Found'}</span>`;
      cap = `<span class="cap">${cap}</span>`;
    }
    const n = retired ? ready : c.have; const picked = picks ? picks.filter((p) => p.id === c.id).length : 0;
    const label = `${c.name}, ${c.r}, ${found ? (n > 1 ? n + ' copies' : 'found') : 'not found yet'}${picked ? `, ${picked} picked to trade up` : ''}`;
    return `<button type="button" class="slot${retired && !(c.id === 'mcash' && ready) ? ' rtd' : ''}" aria-label="${esc(label)}"${pkOn(() => pkDlg({ k: 'card', id: c.id }))}>${n > 1 ? `<span class="q" aria-hidden="true">×${n}</span>` : ''}${picked ? `<span class="sel"></span><span class="selq" aria-hidden="true">${picked}</span>` : ''}<span class="face0">${art}</span>${cap}</button>`;
  }
  function pkHead(M, D) {
    const f = PKS.bf;
    const chips = [['all', 'All'], ['missing', `Missing ${M.missing}`], ['spares', `Spares ${M.spares}`], ['status', `Status ${M.status}`]].map(([k, l]) => `<button type="button" class="${f === k ? 'on' : ''}" aria-pressed="${f === k}"${pkOn(() => pkSet({ bf: k }))}>${l}</button>`).join('');
    const title = M.set ? M.set.name : 'Your Cards';
    const rar = PK_RN.map((r) => { const L = M.counted.filter((c) => c.r === r); return L.length ? `<span><i style="background:var(--${PK_RK(r)})"></i>${r} <b>${L.filter((c) => c.isFound).length}/${L.length}</b></span>` : ''; }).join('');
    return `<div class="bhead"><div><span class="eyb">Packs · Your Binder</span><h2 class="bh1">${esc(title)}. <em>${M.found} of ${M.total} Found.</em></h2></div><div class="filt" role="group" aria-label="Show cards">${chips}</div></div>
<div class="sbar" role="progressbar" aria-label="Set progress" aria-valuenow="${M.found}" aria-valuemin="0" aria-valuemax="${M.total}"><i style="width:${M.total ? (M.found / M.total * 100).toFixed(1) : 0}%"></i></div><div class="rch">${rar}</div>`;
  }
  function pkGroups(M, D, picks) {
    const f = PKS.bf; const show = (c) => (f === 'missing' ? c.inSet && !c.isFound : f === 'spares' ? c.spare > 0 : f === 'status' ? c.status : true);
    let out = PK_RN.map((r) => {
      const all = M.cards.filter((c) => c.r === r); const L = all.filter(show); if (!L.length) return '';
      const set = all.filter((c) => c.inSet); const got = set.filter((c) => c.isFound).length;
      const count = set.length ? `${got} of ${set.length}` : 'Not part of the set';
      return `<section class="grp"><h3><i style="background:var(--${PK_RK(r)})"></i>${r} <span class="c">${count}</span>${set.length && got === set.length ? ' <span class="pill ok">Complete</span>' : ''}</h3><div class="bgrid">${L.map((c) => pkSlot(c, D, picks)).join('')}</div></section>`;
    }).join('');
    if (f === 'all' && M.retired.length) out += `<section class="grp ret"><h3>No Longer Drawn <span class="c">${M.retired.length} · Not part of the set</span></h3><div class="bgrid">${M.retired.map((c) => pkSlot(c, D, null, true)).join('')}</div></section>`;
    return out || `<p class="hint" style="margin-top:20px">${f === 'missing' ? 'Nothing is missing. You found every card in the set.' : f === 'spares' ? 'No spare cards yet. A second copy of a card shows up here.' : 'No cards to show.'}</p>`;
  }
  const pkOldest = (D, id) => D.waiting.find((w) => w.id === id) || D.waiting[0];
  function pkWaitCard(D, open, odds) {
    const L = D.waiting; const n = L.length; const w0 = L[0];
    if (!n) return `<div class="card2"><h3>Packs Waiting <span class="pill n">0</span></h3><p class="hint">No packs to open. Your next one comes with a qualifying order.</p><div><a class="btn bsec" href="${buyHref()}">Buy an Account</a></div></div>`;
    const names = [...new Set(L.map((w) => w.name))];
    const pend = w0.pending; const left = pend ? (w0.left != null ? w0.left : (w0.cards || []).filter((c) => !c.revealed).length) : 0;
    const txt = pend ? `${w0.name}: opened, not revealed. ${pkPl(left, 'card')} to flip${n > 1 ? `, and ${pkPl(n - 1, 'more pack')} waiting` : ''}.` : n > 2 ? `${w0.name} is next. They open oldest first.` : n === 2 ? `${w0.name} and ${L[1].name === w0.name ? 'one more like it' : L[1].name}.` : `${w0.name}.`;
    const covers = L.slice(0, 2).map((w) => `<span>${window.DCR.COMP.PackCover({ pack: w.id, size: 'xs' })}</span>`).join('');
    return `<div class="card2"><h3>Packs Waiting <span class="pill sk">${n}</span></h3><div class="wrow"><span class="wcv" aria-hidden="true">${covers}</span><span class="hint">${esc(txt)}</span></div><button type="button" class="btn pri wide"${pkOn(open)}>${pend ? 'Continue' : 'Open Pack'}</button>${names.length ? `<button type="button" class="lnk"${pkOn(odds)}>Card Odds</button>` : ''}</div>`;
  }
  const pkFive = (D, T) => T.pick.map((p, i) => { const c = D.cards.find((x) => x.id === p.id); return `<button type="button" class="pk5" aria-label="${esc(c.name)}, picked. Swap it for another spare"${pkOn(() => pkSwap(D, T, i))}>${pkCard(c)}</button>`; }).join('');
  const pkQ = (r) => `<span class="q5 q-${r}" role="img" aria-label="1 random ${r} card"><span><b>?</b><em>${r}</em></span></span>`;
  function pkTradeBody(D, T, inDlg) {
    const rb = T.rows.map((x) => `<button type="button" class="${x === T.sel ? 'on' : ''}" aria-pressed="${x === T.sel}"${pkOn(() => pkSet({ tur: x.r, pick: null }))}><i style="background:var(--${PK_RK(x.r)})"></i>${x.r} to ${x.to}<span class="r">${x.list.length} spare</span></button>`).join('');
    const have = T.sel.list.length; const swap = have > T.n ? ' Tap a card to swap it.' : '';
    const go = () => pkSet({ dlg: { k: 'tu-confirm', cards: T.pick.map((p) => p.uid), rarity: T.sel.r } });
    let out = `<p class="hint">Trade ${T.n} spare cards of one rarity for 1 random card of the next, up to ${esc(D.tradeUp.top)}. Status cards can't be traded.</p><div class="tu-rar">${rb}</div>`;
    if (!T.ready) return out + `<div class="sbar thin" role="progressbar" aria-label="Spare ${T.sel.r} cards" aria-valuenow="${have}" aria-valuemin="0" aria-valuemax="${T.n}"><i style="width:${Math.min(100, have / T.n * 100)}%"></i></div><div class="ftr"><p class="hint">You have ${have} spare ${T.sel.r} ${have === 1 ? 'card' : 'cards'}. ${T.n - have} more to go.</p><button type="button" class="btn pri" disabled>Trade Up ${T.n} Cards</button></div>`;
    if (inDlg) return out + `<div class="bench"><div class="five" style="--n:${T.n}">${pkFive(D, T)}</div></div><p class="hint">Picked for you: spare copies first, one of each card kept.${swap}</p><div class="resl">${pkQ(T.sel.to)}<div><b>1 Random ${T.sel.to}</b><p class="hint">Picked when you confirm.</p></div></div><button type="button" class="btn pri wide"${pkOn(go)}>Trade Up ${T.n} Cards</button>`;
    return out + `<div class="bench"><div class="five" style="--n:${Math.min(5, T.n)}">${pkFive(D, T)}</div>${pkIco('arrow', 16)}<div class="res">${pkQ(T.sel.to)}</div></div><div class="ftr"><p class="hint">Spares picked first, one of each card kept.${swap}</p><button type="button" class="btn pri"${pkOn(go)}>Trade Up ${T.n} Cards</button></div>`;
  }
  const pkTradeCard = (D, T) => (T.on ? `<div class="card2"><h3>Trade Up <span class="pill n">${T.n} for 1</span></h3>${pkTradeBody(D, T)}</div>` : '');

  const pkBack = (D, uid) => { const o = ((D.status || {}).owned || []).find((x) => x.uid === uid); return o ? o.id : ''; };
  function pkFramed(D, item, px) { return window.FSFLAIR.frame(`<span class="pkav" style="width:${px}px;height:${px}px;font-size:${(px * 0.36).toFixed(1)}px">${esc(ME.ini)}</span>`, item, px); }
  function pkLook(M, D, preview) {
    const St = D.status || { owned: [], equipped: {} }; const eq = St.equipped || {}; const busy = PKS.eqBusy;
    const owned = (id) => (St.owned || []).find((o) => o.id === id); const def = (id) => M.cards.find((c) => c.id === id);
    const found = M.status;
    const back = (id, label) => { const o = id ? owned(id) : null; const d = id ? def(id) : null; if (id && !o && !d) return ''; const have = !id || !!o; const on = id ? !!(eq.cardBack && eq.cardBack.id === id) : !eq.cardBack;
      return `<button type="button" class="b${on ? ' on' : ''}" role="radio" aria-checked="${on}"${have ? '' : ' aria-disabled="true"'}${busy ? ' disabled' : ''}${pkOn(() => { if (!have || on) return; pkEquip('cardBack', o ? o.uid : null); })}><span class="w">${id ? `<span class="bk">${pkArt(id)}</span>` : '<span class="defb"><span></span></span>'}${have ? '' : `<span class="lock">${pkIco('lock', 16)}</span>`}</span>${label}${have ? '' : `<br>${d.r}`}</button>`; };
    const row = (icon, t, s, ctl, locked) => `<div class="lr${locked ? ' lk' : ''}"><span class="lki${locked ? '' : ' nb'}">${icon}</span><div style="min-width:0"><div class="t1">${t}</div><div class="t2">${s}</div></div>${ctl || '<span></span>'}</div>`;
    const sw = (slot, o, label) => { const on = !!eq[slot]; return `<button type="button" class="sw${on ? '' : ' off'}" role="switch" aria-checked="${on}" aria-label="${label}"${busy ? ' disabled' : ''}${pkOn(() => pkEquip(slot, on ? null : o.uid))}></button>`; };
    // a row per slot: the trader's item, or a locked row naming the rarity of the card that fills it
    const item = (slot, id, title, onTxt, offTxt, icon, lockedTxt) => { const o = (eq[slot] && owned(eq[slot].id)) || owned(id); const d = def(id); if (!o) return d ? row(pkIco('lock'), title, lockedTxt || `${d.r} · Not found yet`, '', true) : '';
      return row(icon(o), title, eq[slot] ? onTxt : offTxt, slot === 'role' ? '<span class="pill ok">Yours</span>' : sw(slot, o, 'Show ' + title.toLowerCase())); };
    const rows = `<div class="lr one"><div><div class="t1">Card Back</div><div class="t2" style="margin-bottom:12px">Shown on every card before you flip it.</div><div class="backs3" role="radiogroup" aria-label="Card back">${back(null, 'Pack Colour')}${back('s_back', 'Launch Season')}${back('s_anim', 'Animated')}</div></div></div>`
      + item('badge', 's_badge', 'Profile Badge', 'On, next to your name', 'Off, hidden from others', (o) => window.FSFLAIR.badge(o, 26))
      + item('frame', 's_frame', 'Leaderboard Frame', 'On, around your picture', 'Off, plain picture', () => pkFramed(D, eq.frame, 24))
      + item('role', 's_role', 'Discord Role', 'Yours. Added once Discord rewards are switched on.', 'Yours. Added once Discord rewards are switched on.', () => `<span class="flr fr-Legendary" style="width:24px;height:24px">${pkArt('s_role')}</span>`)
      + item('foil', 's_found', 'Founding Trader', 'On your profile trophy case', 'Off, hidden from your profile', () => `<span class="trot">${pkArt('s_found')}</span>`, 'Mythic trophy · Not found yet');
    const prev = preview ? `<div class="prev"><span class="t2">How Others See You</span><div class="nmr">${pkFramed(D, eq.frame, 30)}<div class="nm"><span>${esc(ME.first)} ${esc(ME.last)}</span>${window.FSFLAIR.badge(eq.badge, 16)}</div></div></div>` : '';
    return `<div class="look">${rows}</div>${PKS.eqErr ? `<p class="errline" role="alert">${esc(PKS.eqErr)}</p>` : ''}${prev}`;
  }
  const pkLookHead = (M) => `My Look <span class="pill n">${M.status} of ${M.statusN} Found</span>`;
  function pkSetCard(M) {
    if (!M.set) return '';
    const done = M.set.complete;
    return `<div class="card2 rowc">${pkSetBadge(48, done)}<div style="min-width:0"><div class="t1">Set Badge${done ? ' <span class="pill ok">Earned</span>' : ''}</div><p class="hint">${done ? `On your profile since you found all ${M.set.total}.` : `Find all ${M.set.total} to earn the ${esc(M.set.name)} set badge for your profile.`}</p></div></div>`;
  }
  const pkSetBadge = (px, earned) => `<svg class="setb${earned ? '' : ' locked'}" width="${px}" height="${px}" viewBox="0 0 56 56" role="img" aria-label="Set badge${earned ? '' : ', locked'}"><g><rect x="3" y="3" width="50" height="50" rx="14" fill="none" stroke="var(--sky)" stroke-width="2.5"/><rect x="9" y="9" width="38" height="38" rx="9" fill="var(--skyt)"/><text x="28" y="33" text-anchor="middle" font-family="Geist Mono, monospace" font-size="14" font-weight="600" fill="var(--sky)">LS</text></g>${earned ? '' : '<circle cx="46" cy="46" r="9" fill="var(--p2)" stroke="var(--ln)"/><path d="M43.2 46v-1.6a2.8 2.8 0 0 1 5.6 0V46M42.4 46h7.2v4.2h-7.2z" fill="none" stroke="var(--mu)" stroke-width="1.3" stroke-linejoin="round"/>'}</svg>`;
  const pkMore = (SHOPON) => `<div class="card2"><h3>Get More Packs</h3><p class="hint">Qualifying orders come with a pack. Checkout shows which one. Packs never expire.</p><div class="ftr"><a class="btn bsec" href="${buyHref()}">Buy an Account</a>${SHOPON ? '' : `<button type="button" class="lnk"${pkOn(() => pkSet({ tab: 'hist' }))}>Pack History</button>`}</div></div>`;

  // ---- dialogs: centred on desktop, a sheet from the bottom on phones
  function pkDialog(title, body, cls) {
    const close = () => { if (!PKS.busy) pkDlg(null); };
    return `<div class="scrim"${pkOn((ev) => { if (ev.target.classList.contains('scrim')) close(); })}><div class="dlg ${cls || ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}" tabindex="-1"><div class="dh"><h3>${esc(title)}</h3><button type="button" class="x" aria-label="Close"${pkOn(close)}>${pkIco('x')}</button></div>${body}</div></div>`;
  }
  const pkBtn = (label, fn, cls, attrs) => `<button type="button" class="btn ${cls || 'pri'} wide"${attrs || ''}${fn ? pkOn(fn) : ''}>${label}</button>`;
  function pkCardDialog(M, D, id) {
    const c = M.cards.find((x) => x.id === id); const rt = !c && M.retired.find((x) => x.id === id);
    if (rt) {
      // cards no longer drawn: an owned $500 Balance Card still works (owner: honor owned cards), used the same way as other funded cards
      const mine = rt.id === 'mcash' ? rt.copies.filter((o) => o.st === 'ready').sort((x, y) => y.uid - x.uid)[0] : null; const gone = rt.copies.filter((o) => o.st === 'used');
      const where = gone.length ? `<p class="hint">Used on ${gone.slice(0, 4).map((o) => esc(o.usedOn || 'your account')).join(', ')}.</p>` : '';
      return pkDialog(rt.name, `<div class="det${mine ? '' : ' rtd'}">${pkCard(rt, 'md')}</div><p class="body"><span class="pill n">No Longer Drawn</span> ${mine ? `${esc(mine.desc || rt.desc)} You can still use the one you own.` : 'No longer in packs. It stays in your collection.'}</p>${where}<p class="hint">It doesn't count toward the set and can't be traded.</p>${mine ? pkBtn('Use This Card', () => pkSet({ dlg: null, useId: mine.uid, target: null, justApplied: '', useErr: '' })) : ''}${pkBtn('Close', () => pkDlg(null), 'bsec')}`);
    }
    if (!c) return '';
    if (!c.isFound) return pkDialog(c.name, `<div class="det">${pkMiss(c)}</div><p class="body">You haven't found this ${c.r} card yet.</p><p class="hint">It can come from a pack that comes with an order${D.shop !== false && (c.pools || []).includes('shop') ? ', or one bought with credits' : ''}.</p>${pkBtn('Close', () => pkDlg(null), 'bsec')}`);
    const ready = c.copies.filter((o) => o.st === 'ready').sort((a, b) => b.uid - a.uid); const used = c.copies.filter((o) => o.st === 'used');
    // the trader's own copy carries the terms it was drawn with
    const own = ready[0]; const art = `<div class="det">${pkCard(c, 'md')}</div>`;
    const usedTxt = used.length ? `<p class="hint">Used on ${used.slice(0, 4).map((o) => esc(o.usedOn || 'your account')).join(', ')}${used.length > 4 ? ` and ${used.length - 4} more` : ''}.</p>` : '';
    if (c.status) {
      const eq = ((D.status || {}).equipped || {})[c.slot]; const on = !!eq && eq.id === c.id; const o = ((D.status || {}).owned || []).find((x) => x.id === c.id);
      if (!o) return pkDialog(c.name, `${art}<p class="body">${esc(c.desc)}</p>${pkBtn('Close', () => pkDlg(null), 'bsec')}`);
      if (c.slot === 'role') return pkDialog(c.name, `${art}<p class="body"><span class="pill ok">Yours</span> ${esc(c.desc)}</p>${pkBtn('Close', () => pkDlg(null), 'bsec')}`);
      return pkDialog(c.name, `${art}<p class="body">${on ? '<span class="pill sk">Equipped</span> ' : ''}${esc(c.desc)}</p>${pkBtn(PKS.eqBusy ? 'Saving…' : on ? 'Unequip' : 'Equip', () => pkEquip(c.slot, on ? null : o.uid), on ? 'bsec' : 'pri', PKS.eqBusy ? ' disabled' : '')}${PKS.eqErr ? `<p class="errline" role="alert">${esc(PKS.eqErr)}</p>` : ''}`);
    }
    if (!own) return pkDialog(c.name, `${art}<p class="body">${esc(c.desc)}</p>${usedTxt}<p class="hint">You have none left. Another pack or a trade-up can give you one.</p>${pkBtn('Close', () => pkDlg(null), 'bsec')}`);
    return pkDialog('Use This Card', `${art}<p class="body">${esc(own.desc || c.desc)}</p><p class="hint">You have ${ready.length}. It stays in your binder after you use it.</p>${usedTxt}${pkBtn('Use This Card', () => pkSet({ dlg: null, useId: own.uid, target: null, justApplied: '', useErr: '' }))}`);
  }
  // The chance of each rarity and the cards it can hold, for the packs the trader is waiting to open
  function pkOddsDialog(D) {
    const seen = {}; const blocks = D.waiting.filter((w) => { const k = w.id + '|' + (w.odds || []).join() + '|' + w.pool; return w.odds && !seen[k] && (seen[k] = 1); }).map((w) => {
      const rows = PK_RN.map((r, i) => { if (!w.odds[i]) return ''; const names = D.cards.filter((c) => c.r === r && (!w.pool || (c.pools || []).includes(w.pool))).map((c) => esc(c.name)).join(', '); return `<li><span><i style="background:var(--${PK_RK(r)})"></i>${r}<b class="mono">${w.odds[i]}%</b></span><p class="hint">${names}</p></li>`; }).reverse().join('');
      return `<div class="odds"><b>${esc(w.name)}</b><ul>${rows}</ul></div>`; }).join('');
    return pkDialog('Card Odds', `<p class="hint">The chance for each of the three cards. Every card is drawn on its own. Some cards have a monthly or per-person limit: once it is reached, another card of the same rarity or the one below is drawn instead.</p>${blocks}`);
  }
  function pkDialogs(M, D, T) {
    const d = PKS.dlg; if (!d || PKS.open || PKS.useId != null) return '';
    const close = () => pkDlg(null);
    if (d.k === 'card') return pkCardDialog(M, D, d.id);
    if (d.k === 'odds') return pkOddsDialog(D);
    if (d.k === 'tu') return pkDialog('Trade Up', pkTradeBody(D, T, true));
    if (d.k === 'look') return pkDialog('My Look', pkLook(M, D, true));
    if (d.k === 'tu-confirm') {
      const n = {}; d.cards.forEach((u) => { const o = D.own.find((x) => x.uid === u); if (o) n[o.name] = (n[o.name] || 0) + 1; });
      const list = Object.entries(n).map(([k, v]) => `${v}× ${esc(k)}`); const txt = list.length > 1 ? list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1] : list[0] || '';
      const to = PK_RN[PK_RN.indexOf(d.rarity) + 1];
      return pkDialog(`Trade Up ${d.cards.length} ${d.rarity}s?`, `<p class="body">${txt} go for good. You get 1 random ${to} card.</p><p class="hint">You keep one of each card. Status cards are never used.</p>${PKS.busy ? '<button type="button" class="btn pri wide" disabled aria-busy="true"><span class="spin" aria-hidden="true"></span>Trading Up</button>' : pkBtn('Trade Up', () => pkTradeUp(d.cards, d.rarity)) + pkBtn('Cancel', close, 'bsec')}`);
    }
    if (d.k === 'tu-result') {
      const c = d.card; const ready = D.own.find((o) => o.uid === c.uid);
      return pkDialog(`You Got ${/^[AEIOU]/.test(c.r) ? 'an' : 'a'} ${c.r}`, `<div class="det">${pkCard(c, 'md')}</div><p class="body" role="status" style="text-align:center">${esc(c.name)} is in your binder.${d.had ? ' <b>You already had one</b>, so this is a spare.' : ''}</p>${pkBtn('Done', close)}${ready && c.t !== 'status' && c.on !== 'status' ? pkBtn('Use This Card', () => pkSet({ dlg: null, useId: c.uid, target: null, justApplied: '', useErr: '' }), 'bsec') : ''}`, 'glowd');
    }
    if (d.k === 'tu-error') return pkDialog('That Didn\'t Go Through', `<p class="body" role="alert">We couldn't trade up just now. ${esc(pkWhy({ message: d.msg }))}All ${d.cards.length} cards are still in your binder.</p>${pkBtn('Try Again', () => pkTradeUp(d.cards, d.rarity))}${pkBtn('Close', close, 'bsec')}`);
    if (d.k === 'open-fail') return pkDialog('Your Pack Is Still Waiting', `<p class="body" role="alert">We couldn't open it just now. ${esc(pkWhy({ message: d.msg }))}Nothing was lost.</p>${pkBtn('Try Again', () => { PKS.dlg = null; const w = FS.PACKS.waiting.find((x) => x.uid === d.uid) || pkOldest(FS.PACKS, d.id); if (w) pkStart({ id: w.id, name: w.name }, false, w.uid); else render(); })}${pkBtn('Close', close, 'bsec')}`);
    if (d.k === 'done' && M.set) return pkDialog('Set Complete', `<div class="det">${pkSetBadge(104, true)}</div><p class="body" style="text-align:center">You found all ${M.set.total} ${esc(M.set.name)} cards. The set badge is on your profile now.</p><a class="btn pri wide" href="${APPB}/settings?tab=profile">See Profile</a>${pkBtn('Back to Binder', close, 'bsec')}`);
    return '';
  }

  function pkBinder(D, M, T, mob, openW) {
    const picks = T.on && T.ready ? T.pick : null;
    const wait = pkWaitCard(D, openW, () => pkSet({ dlg: { k: 'odds' } }));
    const intro = !M.found && !D.own.length && !D.waiting.length ? `<div class="card2 intro"><div><h2>Your First Pack Comes With Your First Order</h2><p class="hint">${M.total} cards to find in ${esc(M.set ? M.set.name : 'your binder')}. Packs from qualifying orders wait here, and they never expire.</p></div><a class="btn pri" href="${buyHref()}">Buy an Account</a></div>` : '';
    if (mob) {
      const eq = (D.status || {}).equipped || {}; const on = ['cardBack', 'badge', 'frame'].filter((k) => eq[k]).map((k) => ({ cardBack: 'Card back', badge: 'badge', frame: 'frame' })[k]);
      const onTxt = on.length ? on.join(', ').replace(/, ([^,]+)$/, ' and $1').replace(/^./, (c) => c.toUpperCase()) + ' on' : M.status ? 'Nothing switched on' : 'Nothing found yet';
      const lookRow = `<button type="button" class="card2 rowc tap"${pkOn(() => pkSet({ dlg: { k: 'look' } }))}><span class="lrart">${window.FSFLAIR.badge(eq.badge, 22)}${pkFramed(D, eq.frame, 22)}</span><span style="flex:1;min-width:0;text-align:left"><span class="t1">My Look</span><span class="hint">${onTxt}</span></span>${pkIco('chev')}</button>`;
      const tuRow = T.on && !T.ready ? `<button type="button" class="card2 rowc tap"${pkOn(() => pkSet({ dlg: { k: 'tu' } }))}><span style="flex:1;min-width:0;text-align:left"><span class="t1">Trade Up</span><span class="hint">${T.sel.list.length} of ${T.n} spare ${T.sel.r} cards</span></span>${pkIco('chev')}</button>` : '';
      const bar = T.on && T.ready && !PKS.open && PKS.useId == null && !PKS.dlg ? `<div class="tubar" data-fs-overlay="bar"><div style="flex:1;min-width:0"><div class="t1">${T.n} Picked to Trade Up</div><div class="t2">${T.sel.r} to ${T.sel.to} · spares first</div></div><button type="button" class="btn pri"${pkOn(() => pkSet({ dlg: { k: 'tu' } }))}>Trade Up</button></div>` : '';
      return `<div class="binder">${intro}${intro ? '' : wait}${lookRow}${tuRow}<div class="bmain">${pkHead(M, D)}${pkGroups(M, D, picks)}</div>${pkSetCard(M)}${pkMore(D.shop !== false)}</div>${bar}`;
    }
    return `<div class="binder"><div class="bmain">${intro}${pkHead(M, D)}${pkGroups(M, D, picks)}</div><div class="rail">${wait}${pkTradeCard(D, T)}<div class="card2"><h3>${pkLookHead(M)}</h3>${pkLook(M, D, true)}</div>${pkSetCard(M)}${pkMore(D.shop !== false)}</div></div>`;
  }
  // the page before its data has arrived, and when it could not be loaded
  async function pkFetch() {
    if (PKS.fetching) return; PKS.fetching = true; PKS.failed = false;
    try { FS.PACKS = await API('/api/packs'); PKS.fetching = false; } catch (e) { PKS.fetching = false; PKS.failed = true; }
    if (S.page === 'packs') render();
  }
  function pkWaiting(mob) {
    PKF = [];
    const themeCls = LIGHT() ? 'light' : '';
    if (PKS.failed) return `<div class="pk ${themeCls}"><div class="card2 err" role="alert"><span class="eic">${pkIco('alert', 22)}</span><h3>We Couldn't Load Your Packs</h3><p class="hint">Your packs and cards are safe. Check your connection and try again.</p><div><button type="button" class="btn pri"${pkOn(() => { PKS.failed = false; pkFetch(); render(); })}>Try Again</button></div></div></div>`;
    setTimeout(pkFetch, 0);
    const card = '<span class="skl" style="aspect-ratio:5/7"></span>';
    return `<div class="pk ${themeCls}"><div role="status" aria-label="Loading your packs" class="skel"><div><span class="skl" style="height:14px;width:140px"></span><span class="skl" style="height:34px;width:70%"></span><span class="skl" style="height:8px"></span><div class="bgrid">${card.repeat(mob ? 9 : 10)}</div></div>${mob ? '' : '<div><span class="skl" style="height:150px"></span><span class="skl" style="height:220px"></span></div>'}</div></div>`;
  }

  function pPacks() {
    if (!FLAG('packs')) return `<div class="sec first"><div class="empty" style="padding:60px 20px"><b>This section is switched off right now</b><span>Check back later.</span></div></div>`;
    const mob = MOBILE || window.innerWidth <= 860;
    if (!FS.PACKS || !FS.PACKS.cards) return pkWaiting(mob);
    const D = FS.PACKS; const st = PKS; const light = LIGHT();
    if (st.open && st.stage === 'anim' && !PKO.pkoAnim('busy')) st.stage = 'reveal'; // came back to the page after the motion was dropped
    const RN = ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Mythic'];
    const RV = { Common: 'var(--r1)', Uncommon: 'var(--r2)', Rare: 'var(--r3)', Epic: 'var(--r4)', Legendary: 'var(--r5)', Mythic: 'var(--r6)' };
    const fmt = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');
    const INK = { takeoff: '#8CC6FF', climb: '#7FE3B8', jet: '#B9A4FF', strato: '#FFD77E', orbit: '#E4EAF2' };
    const RC = { Common: '#B9B4B1', Uncommon: '#5FD39B', Rare: '#7CC4FF', Epic: '#C3ADFF', Legendary: '#F5CD7A', Mythic: '#FF8A92' };
    const GLOW = { takeoff: 'rgba(124,196,255,.28)', climb: 'rgba(95,211,155,.26)', jet: 'rgba(183,156,255,.3)', strato: 'rgba(242,196,109,.3)', orbit: 'rgba(244,242,241,.24)' };
    const PACKS = D.packs.map((p) => Object.assign({}, p, { glow: GLOW[p.id] || GLOW.orbit }));
    const CARDS = D.cards; const per = D.perDollar || 100;
    const usdOf = (cr) => '$' + (cr / per).toLocaleString('en-US', { maximumFractionDigits: 2 });
    if (!st.sel || !PACKS.find((p) => p.id === st.sel)) st.sel = (PACKS[1] || PACKS[0] || {}).id;
    const sel = PACKS.find((p) => p.id === st.sel) || PACKS[0] || { id: 'takeoff', name: 'Pack', short: 'Pack', price: 0, odds: [0, 0, 0, 0, 0, 0], tag: '', g: '' };
    const opw = st.open ? D.waiting.find((w) => w.uid === st.packUid) || D.waiting.find((w) => w.id === st.open) : null;
    const op0 = PACKS.find((p) => p.id === st.open) || (opw ? { id: opw.id, name: opw.name, short: opw.name.replace(/ Pack$/, ''), price: Infinity, glow: GLOW[opw.id] || GLOW.orbit } : sel);
    const op = Object.assign({}, op0, { ink: INK[op0.id] || '#FFFFFF' });
    const w0 = D.waiting[0];
    const un = D.waiting.length;
    const shortOf = (id) => (PACKS.find((x) => x.id === id) || { short: (D.waiting.find((w) => w.id === id) || {}).name || id }).short;
    const OWN = D.own;
    const ucRaw = st.useId != null ? OWN.find((c) => c.uid === st.useId) : null;
    const uc = ucRaw || CARDS[0] || {};
    const ucUsed = !!ucRaw && ucRaw.st !== 'ready' && !st.justApplied;
    const needs = !['checkout', 'new', 'status'].includes(uc.on);
    const targets = needs ? D.accts.map((a) => { const ok = a.t.includes(uc.on); const on = st.target === a.id; return Object.assign({}, a, { on, off: !ok, fade: ok ? '1' : '.45', note: ok ? '' : 'Not Eligible', border: on ? 'var(--sky)' : 'var(--ln)', dot: on ? 'var(--sky)' : 'var(--mu)', fill: on ? 'var(--sky)' : 'transparent', pick: () => ok && pkSet({ target: a.id, useErr: '' }) }); }) : [];
    const anyTarget = targets.some((a) => !a.off);
    const tgt = st.target || 'the account you pick';
    // Comeback Pass: worded from the card (pct, days) and the failed account picked (failedAt, server packs.traderData)
    const comebackTxt = () => { const pct = uc.pct || 50, days = uc.days || 7; const fa = st.target ? (D.accts.find((a) => a.id === st.target) || {}).failedAt : null; const dt = (ms) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const until = fa ? `until ${dt(Date.parse(fa) + days * 864e5)}, ${days} days after it failed` : `until ${days} days after the evaluation failed`;
      return `Saves ${pct}% off a new evaluation of the same plan, size and route, ${until}. It can be used from 24 hours after the fail${fa ? ` (${dt(Date.parse(fa) + 864e5)})` : ''}.`; };
    const effect = { checkout: uc.id === 'crs' ? 'The discount comes off your next reset automatically.' : uc.t === 'freeAddon' ? 'Saved for your next checkout. It comes off automatically once the add-on is on an evaluation in your cart.' : 'The discount comes off your next checkout automatically.', eval: `Takes effect right away on ${tgt}.`, funded: uc.t === 'priority' ? `Your next payout request on ${tgt} gets a ${uc.hours || 24}-hour review target. If a payout is already waiting there, it gets the target now. A target, not a guarantee: every check still applies.` : `Takes effect right away on ${tgt}.`, failed: uc.t === 'comeback' ? comebackTxt() : `${st.target || 'The account you pick'} restarts at its starting balance, like a paid reset.`, any: `Takes effect right away on ${tgt}.`, new: 'A new account opens on your dashboard right away.' }[uc.on] || '';
    // shop off (server rules.shop, Back Office › Packs › Launch Rules): no buying packs or credits here; packs come with orders
    const SHOPON = D.shop !== false; if (!SHOPON && (st.tab === 'credits' || st.tab === 'shop')) st.tab = 'binder';
    const BUND = D.bundles; if (st.bundle == null) st.bundle = Math.min(2, Math.max(0, BUND.length - 1));
    const b0 = BUND[st.bundle] || { usd: 0, cr: 0, bonus: 0 };
    const bal = D.bal; const canSel = bal >= sel.price; const onShop = st.tab === 'shop', onCred = st.tab === 'credits';
    const hrefCheckout = '/checkout/credits'; const hrefBundle = '/checkout/credits?bundle=' + st.bundle;
    const cur = (st.cur || []); const allF = cur.length > 0 && cur.every((c, i) => st.flipped[i]);
    const packOf = (w) => PACKS.find((x) => x.id === w.id) || { id: w.id, name: w.name, short: w.name.replace(/ Pack$/, '') };
    const keepGoing = () => { const p = PACKS.find((x) => x.id === st.open) || sel; if (un > 0) pkStart(packOf(D.waiting[0]), false, D.waiting[0].uid); else if (bal >= p.price) pkStart(p, true); else pkCloseOpen(); };
    // a pack torn open earlier with cards still face down comes first
    const pend = w0 && w0.pending ? w0 : null; const pendLeft = pend ? (pend.left != null ? pend.left : (pend.cards || []).filter((c) => !c.revealed).length) : 0;
    const histRows = D.hist.map((h, i) => ({ d: h.d, what: h.what.split(': ')[0], det: h.what.includes(': ') ? h.what.split(': ').slice(1).join(': ') : (h.kind === 'earned' && /^Bought /.test(h.what) ? (/^(Bought|Reset|Activation)/.test(h.what) ? 'Earned with a purchase' : 'Earned') : ''), amt: h.delta ? (h.delta > 0 ? '+' : '−') + fmt(Math.abs(h.delta)) : '—', color: h.delta > 0 ? 'var(--ok)' : 'var(--t2)', top: i ? '1px solid var(--ln)' : '0' }));
    const pickDrops = () => { const out = []; const k = Math.max(0, PACKS.indexOf(sel)); const all = RN.filter((r, i) => (sel.odds || [])[i] > 0); const can = all.slice(Math.min(k, Math.max(0, all.length - 3)), Math.min(k, Math.max(0, all.length - 3)) + 3).reverse(); /* cheaper packs show what they mostly drop, dearer packs their best cards */ can.forEach((r) => { const pool = CARDS.filter((x) => x.r === r); if (pool.length && out.length < 3) out.push(pool[k % pool.length]); }); can.forEach((r) => CARDS.forEach((x) => { if (x.r === r && out.length < 3 && !out.includes(x)) out.push(x); })); return out; };
    const drops = pickDrops();
    const V = {
      themeCls: light ? 'light' : '', desk: !mob, mob,
      hrefCheckout, hrefBundle, hrefBar: onCred ? hrefBundle : hrefCheckout, hrefRewards: '/app/rewards',
      secTop: mob ? '14px' : '24px', cardTotal: String(CARDS.length),
      vShop: onShop, vCredits: onCred, vHist: st.tab === 'hist',
      packs: PACKS.map((p) => { const can = SHOPON && bal >= p.price; const on = st.sel === p.id; return Object.assign({}, p, { on, priceTxt: fmt(p.price), usd: usdOf(p.price), ring: on ? '0 0 0 2px var(--bg), 0 0 0 4px var(--sky)' : 'none', lift: on ? 'translateY(-4px)' : 'none', dot: on ? 'var(--tx)' : 'var(--ln)', dotW: on ? '18px' : '6px', btnCls: can ? 'pri' : 'bsec', can, cant: SHOPON && !can, btnTxt: st.busy ? 'Opening…' : st.confirm === p.id ? `Confirm: Spend ${fmt(p.price)} Credits` : 'Open for ' + fmt(p.price), priceInk: on ? 'var(--tx)' : 'var(--mu)', pick: () => pkSet({ sel: p.id, confirm: st.confirm === p.id ? p.id : null }), buy: () => pkStart(p, true) }); }),
      sel: Object.assign({}, sel, { usd: fmt(sel.price) + ' credits · ' + usdOf(sel.price), guarantee: sel.g, odds: RN.map((r, i) => ({ r, color: RV[r], txt: sel.odds[i] ? 'var(--tx)' : 'var(--fa)', pct: sel.odds[i] ? sel.odds[i] + '%' : '—', w: Math.max(sel.odds[i] ? 1.5 : 0, sel.odds[i]) + '%' })).reverse() }),
      oddsTitle: mob ? 'Odds' : 'Odds · ' + sel.name, oddsTop: mob ? '22px' : '40px', oddsPadT: mob ? '0' : '32px', oddsLine: mob ? '0' : '1px solid var(--ln)',
      drops,
      dropDots: drops.map((x, i) => ({ w: i === (st.dropIdx || 0) ? '18px' : '6px', c: i === (st.dropIdx || 0) ? 'var(--sky)' : 'var(--ln)' })),
      dropScroll: (e) => { const el = e.target; const max = el.scrollWidth - el.clientWidth; const i = max <= 0 ? 0 : Math.round(el.scrollLeft / max * (drops.length - 1)); if (i !== (st.dropIdx || 0)) pkSet({ dropIdx: i }); },
      packCols: window.innerWidth < 1180 ? 3 : 5, packGap: window.innerWidth < 1180 ? '28px 20px' : '20px',
      bundleCols: mob ? 2 : Math.min(4, Math.max(1, BUND.length)),
      buyNote: (() => { const C = window.FSPAY && FSPAY.cfg; if (!C && window.FSPAY && !PKS._cfgAsk) { PKS._cfgAsk = 1; FSPAY.config().then(() => pkSet({})).catch(() => {}); } const test = !C || (C.card === 'test' && !C.live); const m = ['card'].concat(!test && (String(C.card).startsWith('stripe') || C.stripeBackup) ? ['Apple Pay'] : [], C && C.crypto ? [`crypto${D.cryptoBonus ? ` (${D.cryptoBonus}% extra)` : ''}`] : []); return `Credits never expire. Bigger bundles add bonus credits. Pay by ${m.length > 1 ? m.slice(0, -1).join(', ') + ' or ' + m[m.length - 1] : m[0]}.`; })(),
      bundles: BUND.map((b, i) => ({ on: st.bundle === i, badge: b.badge || '', creditsTxt: fmt(b.cr), bonusTxt: b.bonus ? ` · +${b.bonus}%` : '', price: '$' + b.usd, border: st.bundle === i ? 'var(--sky)' : 'var(--ln)', bg: st.bundle === i ? 'var(--skyt)' : 'transparent', pick: () => pkSet({ bundle: i }) })),
      bundlePrice: '$' + b0.usd, bundleCredits: fmt(b0.cr),
      howRows: [['Your Balance', fmt(bal) + ' credits'], ['Worth', `${fmt(per)} credits = $1`], ['Earn', `${fmt(D.earnPerDollar || 1)} credit${(D.earnPerDollar || 1) === 1 ? '' : 's'} for every $1 you spend`], ['Use On', SHOPON ? 'Packs and rewards' : 'Rewards']].map(([k, v]) => ({ k, v })),
      histMore: !!D.histMore, histOlder: () => pkOlder(), histBusy: !!st.histBusy, histBtn: st.histBusy ? 'Loading…' : 'Show Older',
      ...(() => { const HPER = 10; const more = !!D.histMore; const pgs = Math.max(1, Math.ceil(histRows.length / HPER)); const pg = Math.min(st.hpg || 0, pgs - 1); const last = pg >= pgs - 1;
        return { hist: histRows.slice(pg * HPER, pg * HPER + HPER).map((h, i) => Object.assign({}, h, i === 0 ? { top: '0' } : {})), hpShow: histRows.length > HPER || more, hpRange: `${histRows.length ? pg * HPER + 1 : 0}–${Math.min(histRows.length, pg * HPER + HPER)} of ${histRows.length}${more ? '+' : ''}`, hpOf: st.histBusy ? 'Loading…' : `${pg + 1} / ${pgs}${more ? '+' : ''}`, hpAtStart: pg === 0, hpAtEnd: (last && !more) || !!st.histBusy,
          hpPrev: () => pkSet({ hpg: pg - 1 }), hpNext: () => { if (!last) return pkSet({ hpg: pg + 1 }); if (more) pkOlder().then(() => { if (FS.PACKS && FS.PACKS.hist.length > (pg + 1) * HPER) pkSet({ hpg: pg + 1 }); }); } }; })(),
      ...(histRows.length ? {} : { hist: [{ d: '', what: 'Nothing yet', det: 'Credits you earn and spend, packs and cards show up here.', amt: '—', color: 'var(--mu)', top: '0' }] }),
      mobBar: mob && SHOPON && (onShop || onCred) && !st.open && st.useId == null, barTitle: onCred ? `${fmt(b0.cr)} credits` : sel.name, barSub: onCred ? (b0.bonus ? `Includes ${b0.bonus}% bonus` : 'No bonus on this bundle') : canSel ? `${fmt(sel.price)} of your ${fmt(bal)} credits` : `Needs ${fmt(sel.price)} · You Have ${fmt(bal)}`,
      barIsLink: onCred || !canSel, barIsBtn: !onCred && canSel, barBtn: onCred ? `Continue · $${b0.usd}` : canSel ? (st.busy ? 'Opening…' : st.confirm === sel.id ? `Confirm: Spend ${fmt(sel.price)} Credits` : 'Open Pack') : 'Buy Credits', barGo: () => (canSel ? pkStart(sel, true) : null),
      opening: !!st.open, op, tearW: mob ? '200px' : '230px', stageH: mob ? '338px' : '350px', belowH: mob ? '150px' : '124px',
      pkoCls: st.stage === 'load' ? 'load' : st.stage === 'anim' ? 'torn go' : st.stage === 'reveal' ? 'rev' : '',
      stScene: st.stage !== 'reveal', stCards: st.stage === 'anim' || st.stage === 'reveal', stTear: st.stage === 'tear' || st.stage === 'load', stAnim: st.stage === 'anim', stReveal: st.stage === 'reveal',
      topLine: st.stage === 'reveal' ? (allF ? 'Added to Your Collection' : mob ? 'Tap a card to flip it. Swipe for the next.' : 'Click each card to flip it') : st.stage === 'anim' ? '' : `${op.name} · 3 cards`,
      hintMain: st.stage === 'load' ? 'Getting Your Pack' : 'Tear to Open', hintSub: st.stage === 'load' ? 'One moment' : mob ? 'Swipe across the top, or tap the pack' : 'Click the pack, or drag across the top seal',
      tearBtn: st.stage === 'load' ? 'Opening…' : 'Tear It Open', cantTear: st.stage === 'load',
      // the tear: the motion runs on its own, then the page moves to the reveal step. A click anywhere skips it.
      tear: (ev) => { if (PKS.stage === 'anim') { PKO.pkoAnim('skip'); return; } if (PKS.stage !== 'tear' || !PKS.cur.length) return; const tok = PKS.tok; const el = ev && ev.target && ev.target.closest ? ev.target.closest('.pko') : null;
        PKO.pkoAnim('run', el, () => { if (PKS.tok !== tok || !PKS.open) return; pkSet({ stage: 'reveal' }); const c = Array.prototype.slice.call(root.querySelectorAll('.pko-card')).find((x) => !x.querySelector('.in.on')) || root.querySelector('.pko-card'); if (c && (!document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected)) c.focus({ preventScroll: true }); });
        pkSet({ stage: 'anim' }); },
      skip: () => { if (PKS.stage === 'anim') PKO.pkoAnim('skip'); },
      revealCls: mob ? 'hs' : '', revealStyle: mob ? 'width: 100%; padding: 6px calc(50% - 115px) 10px; gap: 16px; scroll-padding: 0 calc(50% - 115px);' : 'display: flex; gap: 22px; justify-content: center; padding: 0 24px;',
      revealW: mob ? '230px' : '250px', revealSize: mob ? 'md' : 'lg',
      // a face-down card has nothing of its own on the page: no name, no rarity, no colour
      backArt: (((D.status || {}).equipped || {}).cardBack || {}).id || '',
      sumTxt: (() => { const M = pkModel(D); const n = cur.filter((c) => (st.fresh || {})[c.uid]).length; return `${n ? pkPl(n, 'new card') + '.' : 'No new cards this time.'} ${M.found} of ${M.total} found.`; })(),
      reveal: cur.map((c, i) => { const on = !!st.flipped[i] && !!c.revealed; const isNew = (st.fresh || {})[c.uid]; const fx = (st.fx || [])[i] || 0; const busy = !!st.wait[i]; return { eid: 'pko-c' + i, shown: on, tag: on && isNew != null ? (isNew ? 'New' : 'Spare') : '', tagCls: isNew ? 'new' : '', face: on ? Object.assign({}, CARDS.find((x) => x.id === c.id), c) : null, onCls: on ? 'on' : busy ? 'wait' : '', fxCls: fx ? 'fx' + fx : '', busy, vars: on ? `--rc: ${RC[c.r] || RC.Common}; --dl: ${(st.dl || [])[i] || 0}ms;` : '', dot: on ? '#F4F2F1' : '#3A3A40', label: on ? `${c.name}, ${c.r}` : busy ? `Card ${i + 1}, turning over` : `Card ${i + 1}, face down. Flip it`, flip: () => pkFlip(i) }; }),
      allFlipped: allF, notAllFlipped: !allF, flipBusy: !!st.flipBusy, revErr: st.revErr || '', edge: st.edge || '', edgeOn: !!st.edge,
      flipAll: () => pkFlipAll(),
      toCollection: () => pkCloseOpen({ tab: 'binder', bf: 'all' }),
      again: keepGoing, againLink: SHOPON && !(un > 0) && bal < op.price, againBtn: un > 0 || (SHOPON && bal >= op.price),
      againTxt: un > 0 ? (w0.pending ? `Continue ${shortOf(w0.id)} Pack` : `Open Next Pack (${un} left)`) : bal >= op.price ? `Open Another · ${fmt(op.price)}` : 'Buy More Credits',
      closeOpen: () => pkCloseOpen(),
      using: st.useId != null && !!ucRaw, uc: Object.assign({}, uc, { usedOn: ucRaw ? ucRaw.usedOn : '', gone: !CARDS.some((x) => x.id === uc.id) }), ucUsed, ucReady: !ucUsed && !st.justApplied, ucGo: !ucUsed && !st.justApplied && !(needs && !anyTarget), ucNone: !ucUsed && !st.justApplied && needs && !anyTarget,
      // a card none of the trader's accounts can take: one reason line and a way out, nothing to pick
      ucWhy: { eval: 'You can use this once you have an evaluation in progress.', funded: 'You can use this once you have a funded account from a paid evaluation. Competition and prize accounts can\'t take cards.', failed: 'You can use this once you have a failed evaluation.', any: 'You can use this once you have an open account.' }[uc.on] || 'None of your accounts can take this card right now.',
      ucFoot: 'Once used, a card can\'t be moved to another account.', ucAsk: { checkout: 'Applies at Your Next Checkout', eval: 'Pick an Evaluation', funded: 'Pick a Funded Account', failed: 'Pick a Failed Evaluation', any: 'Pick an Account', new: 'Opens a New Account' }[uc.on] || '',
      ucHint: needs ? (anyTarget ? 'Only accounts this card works on can be picked.' : 'None of your accounts can take this card right now. Keep it for later.') : '', targets, ucEffect: effect, useErr: st.useErr,
      cantApply: (needs && !st.target) || st.busy, applyTxt: st.busy ? 'Working…' : uc.on === 'checkout' ? 'Save for Checkout' : uc.on === 'new' ? 'Open My Free Account' : 'Use on ' + (st.target || 'This Account'),
      applyCard: async () => { if (st.busy) return; PKS.busy = true; PKS.useErr = ''; render();
        try { const r = await API('/api/cards/' + ucRaw.uid + '/use', needs ? { account: st.target } : {}); ucRaw.st = 'used'; ucRaw.usedOn = r.usedOn; PKS.busy = false; PKS.newAcct = !!r.account || PKS.newAcct; pkSet({ justApplied: r.msg || 'Done.' }); }
        catch (e) { PKS.busy = false; pkSet({ useErr: e.message }); } },
      applied: !!st.justApplied, appliedTxt: st.justApplied, appliedAcct: !!(st.justApplied && ucRaw && /^FS-/.test(String(ucRaw.usedOn || ''))), appliedHref: APPB + '/account?acct=' + encodeURIComponent(String((ucRaw && ucRaw.usedOn) || '')),
      closeUse: () => pkCloseUse(),
      sheetJustify: mob ? 'center' : 'flex-end', sheetAlign: mob ? 'flex-end' : 'stretch', sheetMaxW: mob ? '100%' : '460px', sheetMaxH: mob ? '92vh' : '100%', sheetH: mob ? 'auto' : '100%', sheetLine: mob ? '0' : '1px solid var(--ln)', sheetRadius: mob ? '18px 18px 0 0' : '0', useCardW: mob ? '190px' : '240px'
    };
    PKF = [];
    const M = pkModel(D); const T = pkTrade(D);
    // the set was finished since the trader last looked: say so once, when nothing else is on top
    if (M.set && M.set.complete && !(FS.REACCEPT || []).length && !st.open && !st.dlg && st.useId == null) { const k = `fs_set_${M.set.id}_${ME.tid}`; try { if (!localStorage.getItem(k)) { localStorage.setItem(k, '1'); st.dlg = { k: 'done' }; } } catch (e) { /* no storage: the badge still shows */ } }
    const openW = () => { const w = D.waiting[0]; if (w) pkStart(packOf(w), false, w.uid); };
    const tabs = SHOPON ? `<div class="vzchips pkchips" role="tablist" aria-label="Packs sections">${[['binder', 'Binder'], ['shop', 'Shop'], ['credits', 'Credits'], ['hist', 'History']].map(([k, l]) => `<button type="button" role="tab" class="${st.tab === k ? 'on' : ''}" aria-selected="${st.tab === k}"${pkOn(() => pkSet({ tab: k }))}>${l}</button>`).join('')}</div>`
      : st.tab === 'hist' ? `<button type="button" class="btn bsec"${pkOn(() => pkSet({ tab: 'binder' }))}>Back to Binder</button><h2 class="bh1">Pack History.</h2>` : '';
    const main = st.tab === 'binder' ? pkBinder(D, M, T, mob, openW) : window.DCR.render(PK_VIEWS, V, PKF);
    const html = `<div class="pk ${V.themeCls}"><div class="pkwrap${mob && st.tab === 'binder' && T.on && T.ready ? ' hasbar' : ''}${mob && (onShop || onCred) ? ' hasbar' : ''}">${tabs}${main}</div>${window.DCR.render(PK_OVER, V, PKF)}${pkDialogs(M, D, T)}</div>`;
    // a dialog that just opened takes the focus
    if (st.dlg && st.dlgSeen !== st.dlg.k) setTimeout(() => { const n = root.querySelector('.pk .dlg'); if (n) n.focus({ preventScroll: true }); }, 60);
    st.dlgSeen = st.dlg ? st.dlg.k : '';
    const top = st.open ? 'pko' : st.useId != null ? 'use' : '';
    if (top && st.topSeen !== top) setTimeout(() => { const n = pkModal(); if (n && !n.contains(document.activeElement)) { const f = pkTabbable(n)[0]; if (f) f.focus({ preventScroll: true }); } }, 60);
    st.topSeen = top;
    return html;
  }
  // the dialog, sheet or pack opening on top, and what Tab can reach in it
  const pkModal = () => { const L = root.querySelectorAll('.pk [role="dialog"][aria-modal="true"]'); return L[L.length - 1] || null; };
  const pkTabbable = (n) => Array.prototype.filter.call(n.querySelectorAll('button, a[href], input, select, textarea, [tabindex]'), (e) => !e.disabled && e.tabIndex >= 0 && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Tab' || S.page !== 'packs' || S.pal) return; const n = pkModal(); if (!n) return;
    const L = pkTabbable(n); const at = document.activeElement; const i = L.indexOf(at);
    if (!L.length) { ev.preventDefault(); return; }
    if (i < 0 || (ev.shiftKey && i === 0) || (!ev.shiftKey && i === L.length - 1)) { ev.preventDefault(); L[ev.shiftKey ? L.length - 1 : 0].focus(); }
  }, true);
  // design events inside the Packs page: data-pk-click / data-pk-scroll point at the handlers above
  root.addEventListener('click', (ev) => { const el = ev.target.closest && ev.target.closest('[data-pk-click]'); if (!el || !root.contains(el) || el.disabled) return; const fn = PKF[+el.dataset.pkClick]; const lk = ev.target.closest('a[href]'); if (fn) { if (!(lk && lk !== el && el.contains(lk))) ev.preventDefault(); fn(ev); } });
  root.addEventListener('change', (ev) => { const el = ev.target; if (el && el.dataset && el.dataset.pkChange != null && root.contains(el)) { const fn = PKF[+el.dataset.pkChange]; if (fn) fn(ev); } });
  root.addEventListener('scroll', (ev) => { const el = ev.target; if (el && el.dataset && el.dataset.pkScroll != null) { const fn = PKF[+el.dataset.pkScroll]; if (fn) fn(ev); } }, true);
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && root.isConnected && S.page === 'packs' && (PKS.open || PKS.useId != null || PKS.dlg)) { if (PKS.open) pkCloseOpen(); else if (PKS.useId != null) pkCloseUse(); else if (!PKS.busy) pkDlg(null); } });
  // Back and forward never land on a page with a dialog still up
  window.addEventListener('popstate', () => { if (!PKS.busy) PKS.dlg = null; });
