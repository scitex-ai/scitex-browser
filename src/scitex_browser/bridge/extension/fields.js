import { pageAct } from "./page.js";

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
    "passw|pwd|(?:^|[^a-z0-9])(?:pass|pw)(?:[^a-z0-9]|$)|passcode|passphrase|passkey|member.?(id|no)|account.?(no|num|id)",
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
const REGISTRATION_PATH = "(^|/)(register|registration|signup|sign[-_]?up|create[-_]?account)(\\.[a-z0-9]+)?(/|$)";
export const FIELD_RULES = {
  types: ["password", "hidden", "file"],
  autocomplete: "^cc-|password|username|one-time-code|webauthn",
  ident: USERNAME + "|" + IDENT_OTHER, username: USERNAME, identOther: IDENT_OTHER, describes: DESCRIBES,
  dateTypes: DATE_TYPES, dateNotSecret: DATE_NOT_SECRET,
  loginHost: LOGIN_HOST, loginPath: LOGIN_PATH, registrationPath: REGISTRATION_PATH,
};

// The same classifier also runs inside Chromium for snapshots and actions.
export function sensitiveField(field) {
  return pageAct("classify", field, null, FIELD_RULES);
}
