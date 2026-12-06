// Denylist. Pure data and pure functions.
//
// A site listed here is refused for every agent command by default, even
// though its tab sits in the agent group. It is checked in the service worker
// on every command (authorize() in guard.js).
//
// Two tiers:
//   tier 1  webmail, mail/account consoles, domain management (holder, name
//           servers, DNS), cloud and developer consoles,
//           and merchants (shops where an order can be placed; purchase.js).
//           Denied by default. The owner, and only the owner, can lift it for
//           one exact host for 30 minutes with a button in the side panel
//           (unlock.js). No agent command, page, chat text or config does it.
//   tier 2  banking, payments, password managers, sign-in providers, and any
//           address that cannot be parsed. Denied for everybody; the tier-1
//           button does not lift it. Nothing in the UI, in storage, in a
//           config file or on the command line switches it off: changing it
//           means editing this reviewed file.
// A host that matches rules of both tiers is tier 2.
//
// Matching is on the host name only: a listed suffix matches the host itself
// and every subdomain; a listed label matches any dot-separated label.

export const DENY_SUFFIXES = {
  banking: [
    "mufg.jp", "smbc.co.jp", "mizuhobank.co.jp", "japanpost.jp", "rakuten-bank.co.jp",
    "netbk.co.jp", "sonybank.jp", "moneykit.net", "paypay-bank.co.jp", "aeonbank.co.jp",
    "resonabank.co.jp", "sbishinseibank.co.jp", "shinseibank.com", "sevenbank.co.jp",
    "gmo-aozora.com", "jibunbank.co.jp", "shizuokabank.co.jp", "surugabank.co.jp",
    "chase.com", "bankofamerica.com", "wellsfargo.com", "citi.com", "hsbc.com",
    "commbank.com.au", "anz.com", "anz.com.au", "nab.com.au", "westpac.com.au",
    "wise.com", "revolut.com", "sbisec.co.jp", "rakuten-sec.co.jp", "monex.co.jp",
  ],
  payments: [
    "stripe.com", "paypal.com", "paypal.me", "squareup.com", "square.com", "adyen.com",
    "pay.jp", "paypay.ne.jp", "komoju.com", "gmo-pg.com", "epsilon.jp", "sbpayment.jp",
    "pay.amazon.com", "pay.amazon.co.jp", "pay.google.com", "payments.google.com",
    "smbc-card.com", "rakuten-card.co.jp", "saisoncard.co.jp", "jcb.co.jp",
    "americanexpress.com", "visa.com", "visa.co.jp", "mastercard.com", "mastercard.co.jp",
    "eposcard.co.jp", "orico.co.jp", "lifecard.co.jp", "aeon.co.jp", "jaccs.co.jp",
    "viewsnet.jp", "dcard.docomo.ne.jp",
  ],
  "password manager": [
    "1password.com", "1password.eu", "1password.ca", "bitwarden.com", "bitwarden.eu",
    "lastpass.com", "dashlane.com", "keepersecurity.com", "keepersecurity.eu", "nordpass.com",
    "enpass.io", "roboform.com", "passwords.google.com", "pass.proton.me", "keepassxc.org",
  ],
  webmail: [
    "mail.google.com", "gmail.com", "outlook.com", "outlook.live.com", "outlook.office.com",
    "outlook.office365.com", "live.com", "mail.yahoo.com", "mail.yahoo.co.jp", "proton.me",
    "protonmail.com", "fastmail.com", "icloud.com", "zoho.com", "purelymail.com",
    "tuta.com", "hey.com", "mailbox.org",
  ],
  // Control panels of mail and hosting accounts (settings, not a mailbox).
  "mail/account console": [
    "onamae.ne.jp",
  ],
  // Where a domain's holder, name servers and DNS records are changed.
  "domain management": [
    "navi.onamae.com",
  ],
  "cloud or developer console": [
    "aws.amazon.com", "amazonaws.com", "awsapps.com", "cloud.google.com",
    "console.firebase.google.com", "azure.com", "portal.azure.com", "dev.azure.com",
    "github.com", "gitlab.com", "bitbucket.org", "cloudflare.com",
    "vercel.com", "netlify.com", "heroku.com", "digitalocean.com", "npmjs.com", "pypi.org",
    "hub.docker.com",
  ],
  // Shops. Buying there has its own rules and its own reviewed list (purchase.js).
  merchant: [
    "amazon.co.jp",
  ],
  "sign-in provider": [
    "accounts.google.com", "myaccount.google.com", "login.microsoftonline.com",
    "login.live.com", "account.microsoft.com", "appleid.apple.com", "account.apple.com",
    "okta.com", "auth0.com",
    // identity and directory administration: the same class as signing in
    "entra.microsoft.com",
    // identity and directory administration: the same class as signing in
    "entra.microsoft.com",
  ],
};

// Any host with one of these labels is refused, whatever the site.
export const DENY_LABELS = {
  banking: /^(bank|banking|netbank|netbanking|ebank|ib|ginko|ginkou|netbk|shinkin)\d*$/,
  payments: /^(pay|payment|payments|checkout|billing|card|cards|wallet)\d*$/,
  "password manager": /^(vault|passwords?)\d*$/,
  webmail: /^(webmail|mail|email|roundcube|rainloop|owa|imap|smtp|pop)\d*$/,
  "cloud or developer console": /^(console)\d*$/,
  "sign-in provider": /^(signin)\d*$/,
};

// The categories the owner can unlock from the side panel. Every other
// category, known or not, is tier 2.
export const TIER1_CATEGORIES = Object.freeze(["webmail", "mail/account console", "domain management", "cloud or developer console", "merchant"]);

// { host, category, tier }: tier 0 = not denied (category ""), 1 or 2 as above.
// Anything that is not a plain host name is tier 2 ("unparseable").
export function hostDenial(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/\.+$/, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return { host: "", category: "unparseable", tier: 2 };
  const bySuffix = [];
  for (const [category, suffixes] of Object.entries(DENY_SUFFIXES)) {
    if (suffixes.some((s) => host === s || host.endsWith("." + s))) bySuffix.push(category);
  }
  const labels = host.split(".");
  const byLabel = [];
  for (const [category, re] of Object.entries(DENY_LABELS)) {
    if (labels.some((l) => re.test(l))) byLabel.push(category);
  }
  if (labels.some((l) => l.includes("bank"))) byLabel.push("banking");
  const found = bySuffix.concat(byLabel);
  if (!found.length) return { host, category: "", tier: 0 };
  const hard = found.find((c) => !TIER1_CATEGORIES.includes(c));
  if (hard) return { host, category: hard, tier: 2 };
  // Both tier 1: the host's own label says more than its registrar's suffix
  // (webmail.onamae.ne.jp is a mailbox, cp.onamae.ne.jp a control panel).
  return { host, category: byLabel[0] || bySuffix[0], tier: 1 };
}

export function urlDenial(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return { host: "", category: "unparseable", tier: 2 };
  }
  return hostDenial(u.hostname);
}

// The category name when the host is denied (either tier), else "".
export function deniedHostCategory(hostname) {
  return hostDenial(hostname).category;
}

export function deniedCategory(url) {
  return urlDenial(url).category;
}

// Shown to the operator, in one chat line, when such a tab is in the group.
export const CATEGORY_JA = {
  banking: "銀行・証券", payments: "決済・カード", "password manager": "パスワード管理",
  webmail: "Webメール", "mail/account console": "メール・アカウント管理", "cloud or developer console": "クラウド・開発コンソール",
  "domain management": "ドメイン・DNS管理", merchant: "通販サイト", "sign-in provider": "ログイン提供元", unparseable: "判別できないアドレス",
};
