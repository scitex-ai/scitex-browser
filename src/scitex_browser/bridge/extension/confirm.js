// ------------------------------------------- money and irreversible actions
// MONEY: applies to everything, including a plain link and a navigation URL.
const MONEY = new RegExp([
  "pay(ment|ments)?\\b|purchase|\\bbuy|checkout|\\border|billing|\\bcharge|subscribe|unsubscribe",
  "cancel|delete|\\bdel\\b|destroy|terminate|close.?account|withdraw|transfer|renew",
  "kaiyaku|sakujo|ikan|koushin|shiharai|kounyu|moushikomi|kakutei|taikai|meigi|chumon|chuumon|kessai|haishi",
  "支払|購入|申込|申し込|確定|解約|削除|移管|名義変更|注文|決済|退会|廃止|更新|課金|振込|送金|出金|引き落と|キャンセル",
].join("|"), "i");
const SENDING = /\b(send|(?:un|re)?publish)\b|送信|公開/iu;

// ACTION: additionally applies to buttons, submit controls and script links.
const ACTION = new RegExp([
  "confirm|submit|apply|commit|execute|approve|accept|agree|register|sign.?up",
  "remove|reset|revoke|release|upgrade|downgrade|finali[sz]e|complete|proceed",
  "^\\s*(ok|yes|はい)\\s*$",
  "実行|確認|同意|登録|契約する|取消|取り消|承認|適用|解除|申請|リセット|完了|進む|変更する|設定する|保存",
].join("|"), "i");

// DISMISS: a dialog button with exactly one of these labels only closes the dialog.
// (Cancel / キャンセル are not here: MONEY names them, and they are asked everywhere.)
const DISMISS = /^\s*(閉じる|とじる|戻る|もどる|いいえ|やめる|×|✕|close|back|no|dismiss)\s*$/i;

function actionRoute(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null; // cannot tell: ask
  }
  let rest = u.pathname + u.search + u.hash;
  try {
    rest = decodeURIComponent(rest);
  } catch {
    return null; // undecodable: ask
  }
  return rest;
}

export function isMoneyUrl(url) {
  const route = actionRoute(url);
  return route === null || MONEY.test(route);
}

function isSendingUrl(url) {
  const route = actionRoute(url);
  return route !== null && SENDING.test(route);
}

export function navigationConfirmation(url) {
  const route = actionRoute(url);
  // An order history or receipt is a page you read. A commit URL must
  // identify the action itself, not just refer to an order.
  if (route !== null && /^\/(?:[^/?#]+\/)*(?:orders?|order[-_]?(?:history|details?)|purchase[-_]?history|receipts?|invoices?)(?:[/?#]|$)/i.test(route) &&
      !/(?:^|[/?#&=])(?:buy|pay|purchase|send|publish|confirm|commit|submit|checkout|cancel|delete)(?:[/?#&=]|$)/i.test(route)) return "";
  if (isMoneyUrl(url)) return "money or irreversible page";
  return isSendingUrl(url) ? "sending or publishing" : "";
}

// element: what page.js reports for the target of a click
//   { label, href, isLink, submits, formMethod, formAction, inDialog }
// unlocked: the host the owner unlocked for this command ("" on ordinary sites).
// The rules are the same there: his unlock is the grant (see OWNER UNLOCK);
// `unlocked` only changes how a question is worded (unlockedQuestion).
// noAsk: exactly true while his no-ask covers the tab (noask.js).
// Money and identifiable sending or publishing always require approval.
// Returns "" when no confirmation is needed, else the reason shown to him.
export function confirmReason({ cmd, targetUrl, element, noAsk = false, delegated = false }) {
  const quiet = noAsk === true;
  if (cmd === "open" || cmd === "new-tab") return delegated === true ? "" : navigationConfirmation(targetUrl);
  if (cmd === "fill") return ""; // typing changes nothing by itself; secret fields are refused elsewhere
  if (cmd !== "click") return "";
  if (!element || typeof element !== "object") return "unknown element"; // cannot tell: ask
  // Ticking a box or a radio commits nothing; the form's submit is what is asked.
  if (/^input:(checkbox|radio)$/.test(String(element.control || "")) && element.inDialog !== true) return "";
  const label = String(element.label || "");
  if (MONEY.test(label) && delegated !== true) return "money or irreversible action";
  if (SENDING.test(label) && delegated !== true) return "sending or publishing";
  if (element.isLink === true) {
    return element.href && delegated !== true ? navigationConfirmation(element.href) : "";
  }
  // The button that goes on from a dialog is where a page commits: asked, whatever
  // it is called, unless its label is plainly the way out.
  if (element.inDialog === true && !DISMISS.test(label) && !quiet) return "button in a dialog";
  if (ACTION.test(label) && !quiet) return "action that changes something";
  if (element.submits === true) {
    if (String(element.formMethod || "").toLowerCase() === "post" && !quiet) return "form submission";
    if (delegated !== true && element.formAction && isMoneyUrl(element.formAction)) return "money or irreversible action";
    if (delegated !== true && element.formAction && isSendingUrl(element.formAction)) return "sending or publishing";
  }
  return "";
}
