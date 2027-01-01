// The selection belongs to sites. Only live tabs in the shared group can use it.
import { siteHost, tabInAgentGroup, UNLOCK_MS, webUrl } from "./guard.js";
import { urlDenial } from "./denylist.js";
import { confirmReason } from "./confirm.js";

export function eligibleTabs(ctx) {
  const group = ctx.groups.find((item) => item.id === ctx.pinnedGroupId);
  return ctx.tabs.filter((tab) => tabInAgentGroup(tab, group, ctx.pinnedGroupId) &&
    webUrl(tab.url) && urlDenial(tab.url).tier !== 2);
}

export function delegationSites(ctx) {
  return [...new Set(eligibleTabs(ctx).map((tab) => siteHost(tab.url)))].sort();
}

export function makeDelegation(ctx, selected) {
  const sites = new Set(Array.isArray(selected) ? selected : []);
  const hosts = delegationSites(ctx).filter((host) => sites.has(host));
  if (ctx.paused || ctx.expired || !ctx.access || !hosts.length) return null;
  return { hosts, groupId: ctx.pinnedGroupId, pairedAt: ctx.pairedAt, until: ctx.now + UNLOCK_MS };
}

export function liveDelegation(record, ctx) {
  if (!record || !Array.isArray(record.hosts) || ctx.paused ||
      record.groupId !== ctx.pinnedGroupId || record.pairedAt !== ctx.pairedAt ||
      !(Number.isFinite(record.until) && record.until > ctx.now && record.until - ctx.now <= UNLOCK_MS)) return null;
  return record;
}

export function delegationRows(record, ctx) {
  if (!record) return [];
  return eligibleTabs(ctx).filter((tab) => record.hosts.includes(siteHost(tab.url))).map((tab) => ({
    tabId: tab.id, host: siteHost(tab.url), origin: new URL(tab.url).origin, until: record.until,
  }));
}

export function changeHost(record, ctx, host, enabled) {
  if (!record || (enabled && !delegationSites(ctx).includes(host))) return null;
  const hosts = record.hosts.filter((item) => item !== host);
  if (enabled) hosts.push(host);
  return { ...record, hosts };
}

export function delegatesUrl(record, url) {
  return !!record && webUrl(url) && urlDenial(url).tier !== 2 && record.hosts.includes(siteHost(url));
}

export function delegatesAction(record, tabUrl, navigation, element) {
  if (navigation) return delegatesUrl(record, tabUrl) && delegatesUrl(record, navigation);
  const sensitive = element && confirmReason({ cmd: "click", element, noAsk: true });
  const send = /^(?:send(?: message| email| mail)?|送信(?:する)?)$/iu.test(element?.label?.trim() || "");
  if (sensitive && !element.href && !element.formAction && !send) return false;
  return delegatesUrl(record, tabUrl) && !element?.unknownFrameTarget &&
    [element?.href, element?.formAction, element?.frameDestination].every((url) => !url || delegatesUrl(record, url));
}
