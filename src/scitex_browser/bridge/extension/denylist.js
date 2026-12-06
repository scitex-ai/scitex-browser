// Hard denylist. Pure data and pure functions.
//
// A site listed here is refused for EVERY agent command, even though its tab
// sits in the agent group. It is checked in the service worker on every
// command (authorize() in guard.js). Nothing in the UI, in storage, in a
// config file or on the command line switches it off, for anybody: changing it
// means editing this reviewed file.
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
    "onamae.ne.jp", "tuta.com", "hey.com", "mailbox.org",
  ],
  "cloud or developer console": [
    "aws.amazon.com", "amazonaws.com", "awsapps.com", "cloud.google.com",
    "console.firebase.google.com", "azure.com", "portal.azure.com", "dev.azure.com",
    "entra.microsoft.com", "github.com", "gitlab.com", "bitbucket.org", "cloudflare.com",
    "vercel.com", "netlify.com", "heroku.com", "digitalocean.com", "npmjs.com", "pypi.org",
    "hub.docker.com",
  ],
  "sign-in provider": [
    "accounts.google.com", "myaccount.google.com", "login.microsoftonline.com",
    "login.live.com", "account.microsoft.com", "appleid.apple.com", "account.apple.com",
    "okta.com", "auth0.com",
  ],
};

// Any host with one of these labels is refused, whatever the site.
export const DENY_LABELS = {
  banking: /^(bank|banking|netbank|netbanking|ebank|ib|ginko|ginkou|netbk|shinkin)\d*$/,
  payments: /^(pay|payment|payments|checkout|billing|card|cards|wallet)\d*$/,
  "password manager": /^(vault|passwords?)\d*$/,
  webmail: /^(webmail|mail|email|roundcube|rainloop|owa|imap|smtp|pop)\d*$/,
  "cloud or developer console": /^(console|signin)\d*$/,
};

// Returns the category name when the host is hard-denied, else "".
// Anything that is not a plain host name is denied ("unparseable").
export function deniedHostCategory(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/\.+$/, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return "unparseable";
  for (const [category, suffixes] of Object.entries(DENY_SUFFIXES)) {
    if (suffixes.some((s) => host === s || host.endsWith("." + s))) return category;
  }
  const labels = host.split(".");
  for (const [category, re] of Object.entries(DENY_LABELS)) {
    if (labels.some((l) => re.test(l))) return category;
  }
  if (labels.some((l) => l.includes("bank"))) return "banking";
  return "";
}

export function deniedCategory(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return "unparseable";
  }
  return deniedHostCategory(u.hostname);
}

// Shown to the operator, in one chat line, when such a tab is in the group.
export const CATEGORY_JA = {
  banking: "銀行・証券", payments: "決済・カード", "password manager": "パスワード管理",
  webmail: "Webメール", "cloud or developer console": "クラウド・開発コンソール",
  "sign-in provider": "ログイン提供元", unparseable: "判別できないアドレス",
};
