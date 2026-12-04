// Discord bot plugin (dc_alerts): DM alerts: near-drawdown, pass, breach, payout status and KYC (the kyc and kycmore emails, through onMail), at most once per
// account per day, each one switched off in trader Settings (users.settings). Backs off 7 days when Discord answers 50007.
// Built in lane dc-alerts. The plugin interface (commands, autocomplete, components, tick, clock, onMail, onLink, forget, forTrader,
// adminActions, traderActions) and the shared helpers are described at the top of server/discord.js (section 6).
// Empty until then: the registry loads it and finds nothing to run.
module.exports = {};
