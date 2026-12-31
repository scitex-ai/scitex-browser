// Secret-field rules for the SciTeX Browser Bridge (floor (B) in guard.js).
// Pure data and functions; the same rules are handed to the injected page
// functions (page.js), so the extension and the page judge a field alike.

// Sign-in addresses (also used by guard.js isLoginUrl).
export const LOGIN_HOST = "(^|\\.)(login|signin|sso|auth|idp)\\d*\\.";
// a whole path segment: /login, /users/sign_in, /Login.aspx - not /blog/login-tips
export const LOGIN_PATH = "(^|\\/)(log[-_]?in|sign[-_]?in|logon|sso|authenticate|reauth)(\\.[a-z0-9]+)?(\\/|$)";

// -------------------------------------------------------------------- fields
// Fields whose value is never shown to an agent and that an agent never
// fills. The same rules are handed to the injected page functions.
// USERNAME: a name a person signs in with. Secret wherever there is something
// to sign in to; an ordinary field on a page that has none (plainUsername).
const USERNAME = "login|user.?(id|name)|ログイン";
// IDENT_OTHER: secret everywhere, whatever the page. A "code" is secret unless it is
// named as a postal or country code (an address form, 2026-12-24).
const IDENT_OTHER = [
    "passw|pwd|passcode|passphrase|passkey|member.?(id|no)|account.?(no|num|id)",
    "card|cvv|cvc|csc|security.?code|expir|secret|otp|one.?time|totp|mfa|2fa|verif|(?<!o)auth|token|\\bpin\\b|(?<!(?:post|postal|zip|country)[ _-]?)\\bcode\\b",
    "ninsho|ninshou|anshou|kouza|bangou",
    "認証|暗証|パスワード|カード|セキュリティコード|ワンタイム|確認コード|口座|有効期限|会員番号|お客様番号|秘密",
].join("|");
// DESCRIBES: a free-text note about something (a token page's "Note": name
// oauth_access[description], placeholder "What's this token for?"). Its label and
// placeholder say what the thing is for, so only its own name and id are judged.
const DESCRIBES = "(^|[^a-z])(description|note|notes|comment|memo)([^a-z]|$)";
// A date picker (type date / datetime-local) is never a card expiry (cards ask
// MM/YY in text or month fields): "expires_at" on such a field is just a date.
const DATE_TYPES = ["date", "datetime-local"];
const DATE_NOT_SECRET = "expir\\w*|有効期限";
export const FIELD_RULES = {
  types: ["password", "hidden", "file"],
  autocomplete: "^cc-|password|username|one-time-code|webauthn",
  ident: USERNAME + "|" + IDENT_OTHER, username: USERNAME, identOther: IDENT_OTHER, describes: DESCRIBES,
  dateTypes: DATE_TYPES, dateNotSecret: DATE_NOT_SECRET,
  loginHost: LOGIN_HOST, loginPath: LOGIN_PATH,
};

// A public form may ask for a user name on some other service
// with nothing to sign in to. Such a field is ordinary ONLY when all hold:
//   - it is a text input (the type and autocomplete rules have already passed);
//   - its names match USERNAME and nothing in IDENT_OTHER;
//   - the page reports no password inputs and no frames;
//   - the page's address is not a sign-in address.
// A fact the page did not report counts against it.
function plainUsername(field, type, ident) {
  return type === "text" && field.passwordInputs === 0 && field.hasFrames === false && field.loginUrl === false &&
    new RegExp(FIELD_RULES.username, "i").test(ident) && !new RegExp(FIELD_RULES.identOther, "i").test(ident);
}

// field: { type, autocomplete, name, id, label, placeholder, passwordInputs, hasFrames, loginUrl }
// Returns "" for an ordinary field, else why it is treated as secret.
export function sensitiveField(field) {
  if (!field || typeof field !== "object") return "unknown field";
  const type = String(field.type || "text").toLowerCase();
  if (FIELD_RULES.types.includes(type)) return type + " field";
  const ac = String(field.autocomplete || "").toLowerCase();
  if (ac && new RegExp(FIELD_RULES.autocomplete, "i").test(ac)) return "autocomplete=" + ac;
  const own = [field.name, field.id].map((v) => String(v || "")).join(" ");
  const ident = new RegExp(DESCRIBES, "i").test(own) ? own
    : [field.name, field.id, field.label, field.placeholder].map((v) => String(v || "")).join(" ");
  const seen = DATE_TYPES.includes(type) ? ident.replace(new RegExp(DATE_NOT_SECRET, "gi"), "") : ident;
  const m = new RegExp(FIELD_RULES.ident, "i").exec(seen);
  return m && !plainUsername(field, type, seen) ? "field named like a secret (" + m[0] + ")" : "";
}

