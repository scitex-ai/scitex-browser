# scitex_browser.bridge

Lets named agents on another machine operate web pages in the operator's
**own Chrome**, limited to the tabs he has put into the tab group
**`SciTeX Agents`**.

```
agent host                         browser host (loopback only)            Chrome
scitex-browser-bridge  --ssh-->    _server.py  127.0.0.1:9344  <--ws--     extension (side panel)
```

| Part | File | Runs on |
|---|---|---|
| Agent command `scitex-browser-bridge` | `_cli.py` | agent host |
| Relay (stdlib + `websockets`) | `_server.py` | browser host, 127.0.0.1 only |
| Chrome extension (MV3, unpacked) | `extension/` | the operator's Chrome |

Nothing listens on a network interface. The agent host reaches the relay by
running a short client over SSH on the browser host.

## The model: the tab group is the grant

A tab the operator has placed, by hand, in the group `SciTeX Agents` may be
read, navigated, clicked and filled by a named agent, with no question per
action and no list of sites. Taking the tab out of the group, or pressing
pause, ends that at once: every command is checked against the browser's own
tab and group data when it arrives and again immediately before it acts.

The extension has no code that creates, moves or groups a tab, a group or a
window, and there is no agent command for it.

## What nothing switches off (the floor)

| | Rule | Where |
|---|---|---|
| A | **Denylist.** Banking, payment, password-manager and sign-in-provider sites (tier 2) are refused on every command, though the tab sits in the group. Webmail, mail/account-console and cloud/developer-console sites (tier 1) are refused the same way until the owner himself allows one exact host for 30 minutes from the side panel (see "Owner-unlocked hosts"). The chat shows one line with the reason. | `denylist.js`, `authorize()` in `guard.js` |
| B | **Secret fields.** Password, one-time-code and payment-card fields are never read and never filled; their values are `[HIDDEN]` in snapshots. Card-shaped numbers and labelled account numbers are masked in page text. A field named like a user name (`login`, `user id`, `user name`, ログイン) is a credential too, with one narrow exception since 0.4.9: a plain text input whose names match nothing else in the secret list, with no credential `autocomplete`, on a page that has no password input at all (hidden ones counted) and whose address is not a sign-in address, is an ordinary field (a public form asking for a "GitHub username"). Member, account and customer numbers, codes and card fields stay secret everywhere. On a page that shows a password box nothing is clicked or filled: the chat says 「このサイト（ホスト名）のログインが切れています」 and the operator signs in himself. | `FIELD_RULES`, `sensitiveField()`, `page.js` |
| C | **Money and irreversible actions** (pay, buy, apply, confirm, cancel, delete, transfer, renew, change of holder, any POST form submit, any button inside a dialog that is not plainly its way out, …; Japanese and English words on the element, and the address behind a link or a navigation) are asked with **one yes/no line in the chat**. Unanswered for 120 seconds means no. | `confirmReason()` |

There is no setting, storage key, configuration entry or command-line flag
that removes A or B, for anybody. The one exception is stated in the next
section: the owner's own 30-minute unlock of a tier-1 host, which no agent,
page, chat text, relay request or command-line flag can make.

For C nothing silences the question, for any length of time. Before 0.4.8 he
could answer 「この会話中は聞かない」; on 2026-12-06 that let a scripted final
confirmation of a change of domain holder through unasked, and it is removed
together with everything that fed it. Every money or irreversible action is
its own item, answered by itself.

### The approvals queue (0.4.8)

Before 0.4.8 a command that needed his yes blocked for 120 seconds and then
counted as "no"; he was rarely looking, so most such commands died. Now:

- The command returns at once with `pending: <id>`. Nothing has been done.
- The item waits in the side panel: who asks, the site's origin, what kind
  (order, sign-in, reload, action on a site he allowed, action), the question,
  since when, and the item's own hash (12 hex digits; for a reload the hash
  of the staged folder). Each item has はい and いいえ. There is no button
  that answers several items and none that stops the asking.
- The agent asks for the outcome: `approvals wait <id>` (or `list`), and can
  withdraw its own item with `approvals cancel <id>`. No command approves.
- The badge shows how many are waiting. ONE desktop notification is raised
  when the queue stops being empty and cleared when it is empty again.
- An item ends by itself after 24 hours, when its tab is closed, when its tab
  shows another page (path or host; query and fragment are ignored), on pause,
  on a new conversation and on a new pairing. The queue lives in
  `chrome.storage.session`: it does not survive a restart of Chrome or a
  reload of the extension.

**What a longer wait changes, and what covers it.** The time between request
and yes was at most two minutes; it can now be hours. In that time a page can
re-render, an agent can drive the tab elsewhere and back, an order's total
can change, a staged folder can be rewritten. So his yes is bound to what he
was shown:

1. Each item stores a fingerprint of what its question was built from: the
   control (label, name, kind, address, form action and method, whether it
   submits, whether it is in a dialog) and the page's path; on a site he
   allowed also the visible form fields and, for a fill, the value; for a
   sign-in the recognised kind; for an order the merchant and the order key
   (items, quantities, total, address); for a reload the staged hash.
2. On his yes the stored command runs again FROM THE TOP as a fresh command:
   pause, timer, group, denylist, unlock, `--allow-write`, secret fields, the
   sign-in rules, the purchase gate and its caps are all evaluated on the page
   as it is then. Nothing is skipped because he said yes.
3. That run must arrive at the same kind of question with the same
   fingerprint, in the same tab. If it arrives at another question, at no
   question, or in another tab, nothing is done
   (`denied: what was asked has changed …`). A page that changed so that no
   question would be needed is therefore not acted on with an old yes.
4. The re-checks that followed a yes before 0.4.8 are unchanged and still run
   after that: host decision again, same control again, fields unchanged,
   order read again and compared, ledger written before the press.
5. An item is claimed once (pending to running) before it runs, so two clicks
   or two panels cannot run it twice.

What it does not cover: a change the fingerprint does not see. The text of
the page around the control, and what the site's server does with the same
form, are not in it. An agent that can already operate the tab can make the
same request again; it cannot make the answer.

**Who can do what.** The yes is accepted only from the side-panel page
(`isPanelSender`), by one message that names one item. An agent command, a
relay message, a web page, a notification and chat text cannot answer. An
agent can add items (by sending commands), read the state of items queued
under its own name and cancel them. The name is the one it claims over the
shared agent token, as for every command: one agent can see and cancel
another's items by claiming its name, and cannot approve anything.

### A waiting question cannot be missed

While anything waits in the queue:

- the toolbar badge is red and shows the count;
- one desktop notification says what the first item asks
  (「エージェントが確認を待っています: …」) and stays until the queue is
  empty. It has **no buttons and cannot answer**: clicking it only opens the
  side panel (`attention.js`, the only file that uses `chrome.notifications`
  or `chrome.sidePanel.open`). The panel is never opened without that click;
- the panel pins every waiting item at the top, in red, with its own
  はい / いいえ buttons.

The answer is accepted from the side panel page only.

## Sign-in pages: one press, asked every time

Signing in is the owner's. On a sign-in page (a sign-in address, or any page
that shows a password box) an agent fills nothing, reads no field value and
clicks nothing, with one exception since 0.4.4: it may press the page's own
sign-in button, so that the browser submits what it has saved.

- **Asked every time.** `--allow-write click SELECTOR` on that button raises
  the yes/no question, naming the site: 「[www.example.com] ボタン「ログイン」を
  押してよいですか？ ログインボタンを押します。ID・パスワードはブラウザーに保存済みの
  ものが使われ、エージェントは読みも入力もしません。」 No timer and no
  unlock answers it; it is its own item in the queue. It is written to the audit log
  (`signInPress`).
- **How the button is recognised** (`signInPress` in `guard.js`); everything
  must hold, anything unclear is refused: a real `<button>` or
  `<input type=submit|button|image>` (never a link, field, checkbox or
  `role=button`); its label is exactly ログイン / サインイン / Log in / Sign in
  (or exactly a passkey phrase such as 「パスキーでログイン」); no other button has
  that label; and it is in the form holding the page's single visible password
  box (or, on a page built without `<form>`, the page has exactly one password
  box, outside any form). A form with two password boxes (sign-up, password
  change) is refused.
- **Unchanged.** No fill on any field of a sign-in page. No click on anything
  else there (password reset, "show password", account creation, "next").
  `snapshot` of a sign-in page returns no field value at all, the login id
  included. Banking, payment, password-manager and sign-in-provider hosts
  (accounts.google.com, entra.microsoft.com, ...) are refused before any of
  this, for this click too.

**What a scripted click can and cannot do.** The press is `element.click()`
from `chrome.scripting`: a synthetic event, not a user gesture. Chrome fills a
saved password on page load for display but, as a protection, does not hand
the value to the page until the user has clicked or typed on that page. So on
a sign-in page the owner has not touched since it loaded, the form is likely
to be submitted with an empty password and the site answers "wrong password"
or stays on the page. `form.requestSubmit()` is no different (no gesture).
Only trusted input through the `debugger` permission (`Input.dispatchMouseEvent`)
counts as a gesture; that permission lets an extension drive and read every
page, shows a warning banner, and is NOT added here: it would be a separate
decision. When the page is still a sign-in page after the press, the answer
carries `signInRequired` and a `note` saying so.

**Measured, 2026-12-06, real Chrome, extension 0.4.4:** on a sign-in page with
the ID and password autofilled by Chrome, the owner said yes, the button was
recognised and clicked, and the page stayed on the sign-in address with
"required field" errors under both the ID and the password. Chrome did not
release the saved credentials to the scripted click. So this press does not
sign him in on a page he has not touched; in practice he presses the button
himself. The code is kept, is not extended, and the `debugger` permission is
not added.

## Purchases on a merchant site

Since 0.4.7 an agent can take an order on a merchant to the last button, and
press that button with the owner's yes. Every bound below is a refusal in
code (`purchase.js`, `purchasestore.js`, `orderpage.js`) with a test
(`purchase.test.mjs`).

- **Which sites.** `MERCHANTS` in `purchase.js`: today one exact host,
  `www.amazon.co.jp`. Adding one means editing that reviewed file; nothing in
  storage, a message, a config file or the command line does it. A look-alike
  or IDN host matches nothing. On every other site a control that reads like
  placing an order (注文を確定する, 今すぐ買う, Place your order, ...) is refused
  outright.
- **Denied by default.** `amazon.co.jp` is now a tier-1 host (category
  `merchant`): the owner allows it from the side panel for 30 minutes, and
  while that holds every fill and every click that is not a plain link is
  asked, as on mail and console sites. (Before 0.4.7 it was an ordinary site.)
- **Spending caps.** Menu → 「購入の上限を設定」: per order and per 24 hours, in
  yen. Kept in `chrome.storage.local` (`purchaseCaps`); the only writer is the
  side-panel message handler behind `isPanelSender`, and no bridge command or
  relay message reaches it. Over a cap the order is refused, not asked. No
  caps = no purchase. Orders are counted in `purchaseLedger` at the press.
- **The order button.** Recognised only when its name is exactly 注文を確定する /
  ご注文を確定する / Place your order, on a real button, with one or two such
  buttons on the page. 今すぐ買う / 1-Click style buying is refused. On the
  order confirmation page nothing except that button is pressed.
- **The question.** Asked every time, as its own item in the queue; no
  timer and no site permission answers it. It is built by the extension from the
  merchant's page: item titles, quantities, total, delivery address, and the
  caps. If any of these cannot be read as exactly one thing, the order is
  refused. The desktop notification shows the first line only (site and
  total); the address is shown in the panel only.
- **One yes, one order.** After the yes the page, caps and ledger are read
  again; any difference in items, quantities, total or address cancels. Then
  one press.
- **Payment.** Card, CVV, expiry and bank fields are secret fields: never
  read, never filled, `[HIDDEN]` in `snapshot`. A page that shows such a box
  refuses with `ownersHands: true`. Banks, payment processors and sign-in
  providers stay tier 2; if a press lands off the merchant (3-D Secure, a
  processor) the answer carries `ownersHands` and a `note`, and nothing more
  is done there.
- **Audit.** `order: { origin, items: <sha256 of "qty x title" lines>, total,
  currency }` with the time and the agent. No address, no payment detail.
  A change of the caps is audited (`owner-purchase-caps`).

**Not verified** (no real Chrome and no Amazon session here): the structure of
Amazon's order confirmation page. The selectors for item titles, quantities
and the address in `MERCHANTS` are guesses, and so is the wording of the
total's label. If a guess is wrong the order is unreadable and refused; it
cannot press on a wrong guess. Expect the first real attempt to be refused
with the name of the part that could not be read; the selectors are then
corrected from a `snapshot` of that page. Also unverified: whether Amazon
accepts a scripted click on the order button, and card boxes inside
cross-origin frames are not seen by the card-box check.

## Owner-unlocked hosts (mail and console sites)

The denylist is the default against an agent that a web page has talked into
something. It is not a ceiling on the owner. It has two tiers:

| Tier | Sites | Who can lift it |
|---|---|---|
| 1 | webmail, mail/account consoles, cloud and developer consoles | The owner, for one exact host on one tab, for 30 minutes, with a button in the side panel |
| 2 | banking, payments, password managers, sign-in providers and identity administration (`entra.microsoft.com`); any address that cannot be parsed; any host that matches a rule of both tiers | Nobody. The tier-1 button does not offer it and a record written for it covers nothing. A later opt-in for tier 2 would be a separate control with its own warning and its own review (`PANEL_GESTURE_TIERS` in `guard.js`). |

What the owner sees:

1. He puts the tab (say a mail control panel) in the group
   "SciTeX Agents". An agent command on it is refused with
   `denied: mail/account console — the owner can allow it for 30 min from the side panel`.
2. The side panel shows, under the header, a row with the host and the button
   「このサイトをエージェントに操作させる（30分）」. He presses it.
3. The row becomes 「操作を許可中: mail.example.com（残り 30 分）」 with a
   「やめる」 button. The agent can now read and operate that tab.
4. Before every fill and every click that is not a plain link, a yes/no line
   appears in the chat showing what would be sent: the control's label and the
   visible fields of its form with their values (for a fill: the field's label
   and the value). Each is its own item in the queue. If the fields change
   between the request and his yes, or after it, the action is refused.
5. It ends after 30 minutes, or earlier when he presses 「やめる」, closes the
   tab, takes the tab out of the group, pauses, pairs again, or restarts
   Chrome. Putting the tab back or resuming does not bring it back.

Rules, and where they are enforced (all in the extension):

- **Only his click in the side panel unlocks.** The request is accepted from
  the panel page alone (`isPanelSender`, checked in the message listener and
  again in `unlockDecision()`): not from a script in a web page, a web page,
  another extension, chat text, the relay, the CLI or any agent command. The
  message carries a tab id; the host is read from that tab in the browser.
- **Exact host, one tab.** `mail.example.com` does not unlock
  `webmail.example.com`, and not the same host in another tab.
- **Session only.** The record lives in `chrome.storage.session`; the one
  exception is the hand-over across a reload he approved (below), which lasts
  seconds and lengthens nothing. Every command re-reads it against
  the browser's current tabs, on arrival and again immediately before acting.
- **Secret fields unchanged.** Password, one-time-code and card fields are
  still never read or filled, snapshots still show `[HIDDEN]`, and a page that
  shows a password box is still not touched. A secret field's value is not
  shown in the yes/no line either.
- **Audit.** `owner-unlock` and `owner-relock` (with the reason) are written
  to the browser host's `audit.jsonl`; a command that ran on an unlocked host
  carries `unlocked: <host>`. `list` and `status` print
  `unlocked: mail.example.com until 18:55`.

## Host access, stated plainly

For the group to be the grant, Chrome has to let the extension see and script
whatever site a grouped tab shows. The extension therefore asks **once**, on
the operator's click on 「有効にする」 in the panel, for the optional host
permission `https://*/*`. Chrome's own dialog words this as reading and
changing data on all websites.

What that means:

- Technically, after that click Chrome lets this extension read the address
  and title of every https tab and inject script into any https page.
- The code does so only for tabs in the pinned group, after the denylist and
  field rules above. The guard tests assert the single decision point and the
  absence of tab-creating, tab-moving, cookie, history, download, debugger and
  network APIs.
- Nothing is granted by installing or updating; the manifest has no
  `host_permissions`. He can take the access back at any time in
  `chrome://extensions` → the extension → site access.
- A compromise of the extension's own files on disk would have that access.
  The folder is written only by `setup --stage-windows`.

## The panel

The header reads `SciTeX Agents (vN.N.N)`: the version of the extension that
is loaded, read from its manifest.

The input box is about four lines high, grows with the text up to 40% of the
panel and then scrolls. Enter sends, Shift+Enter breaks the line, and an Enter
that confirms a Japanese conversion never sends.

### Where the panel shows

The side panel belongs to the tabs in the agent group. On a tab outside the
group there is no panel: `panelscope.js` switches it on, tab by tab, for the
group's tabs and off for every other tab (`chrome.sidePanel.setOptions` with
`tabId`), each time a tab is activated, created, attached or closed, changes
group, a group is created, renamed or removed, and when the worker starts.
While no agent group exists the panel is available on every tab, so setup and
pairing stay reachable. This decides display only; what agents may touch is
still decided by `authorize()`, unchanged.

What Chrome does and does not allow here:

- Switching to a tab where the panel is switched off hides it. Switching back
  to a group tab where it was open shows it again by itself (Chrome's
  documented behaviour for a per-tab panel).
- An extension cannot open the side panel on its own; Chrome requires his
  click. So on a group tab where it was not opened yet, and after the
  extension is reloaded, he clicks the toolbar icon once.
- The toolbar icon works from any tab. On a group tab it opens the panel. On
  any other tab it takes him to the group tab he used last and opens the
  panel there. With no agent group it opens the setup panel where he is.
- A waiting item still reaches him on an outside tab: the red badge with
  the count and the desktop notification are shown there too, and clicking the
  notification or the toolbar icon takes him to the group tab with the panel.

Only his click on the toolbar icon or on that notification activates a tab or
focuses a window (`bring()` in `attention.js`). No agent command, relay
message or page reaches it; the test ban on tab activation and
`chrome.windows` is lifted for that one function only.

### Reloading the extension (`reload-extension`)

`scitex-browser-bridge --allow-write reload-extension` asks the extension to
load itself again from its folder (`chrome.runtime.reload()`), so a version
staged with `setup --stage-windows` starts running. Chrome does not let an
extension script a `chrome://extensions` tab, so putting that tab in the agent
group does not help; this command is the supported way.

Loading new extension code is the owner's decision, every time:

- It ALWAYS raises the yes/no question in the panel, with the badge and the
  notification: 「アドインを更新しますか？（いま v0.4.1 → 新しい版 v0.4.2）」.
- Nothing answers it for him: not the timer, not an unlock window. It is
  not a page command and never passes `authorize()`. It waits in the
  queue as its own item; いいえ, or no answer within 24 hours, means
  nothing happens.
- It needs `--allow-write`, is refused while paused, and is written to the
  audit log like every command.

**What his yes approves is pinned.** The staged folder can be written by
whoever can stage, and its manifest version is only what the folder says of
itself. So:

1. The relay hashes the staged folder when the command arrives: SHA-256 over
   every file in it, sorted by path, path and content (`_pin.py`,
   `tree_sha256`). The relay is the process that can read that folder: it is
   `_server.py`, running in WSL on the browser host (the laptop) as his Linux
   user, and the folder is `%USERPROFILE%\scitex-browser-bridge\extension`,
   which it finds itself (`staged_dir`), not from a file.
2. It refuses, without asking him, unless the hash equals its pin. The pin is
   `extension.sha256`, committed beside the extension sources
   (`python _pin.py write`; a test fails when it does not match the sources,
   so every reviewed merge carries its own pin) and copied by `setup` beside
   the relay's `_server.py`. The relay reads it once, when it starts. It is
   never read from the staged folder: a pin file placed there is just one
   more file, which changes the hash (tested).
3. The question shows both versions and a short form of the hash:
   「いま v0.4.1 → 新しい版 v0.4.2」「照合コード: f7ef-1a00-3419」, and one
   line on what changes: `WHATS_NEW` in the staged `whatsnew.js`, which the
   relay reads from the same bytes it hashed, only when the hash is the pin,
   the line names the staged version, and it is one short printable line.
   Otherwise the question shows the version numbers alone.
   The extension asks nothing without a well-formed hash from the relay; an
   agent cannot supply one (the relay drops the agent's arguments).
4. After his はい the extension does not reload by itself. It tells the
   relay (`reload-approved`, with the hash his item showed). The relay
   hashes the folder THEN, which may be hours after the request, and sends
   `reload-go` only if that hash is its pin and is the hash he was shown;
   otherwise `reload-refused`. The extension reloads on `reload-go`, for
   that hash, within 15 seconds, once.
5. Audit (`audit.jsonl` on the browser host): the queued request, with the
   running version, the staged version and the full staged hash, the agent
   and the time; his answer; then a line `stage: go` or `stage: refused`
   with the staged and pinned hashes.

**What is carried over.** A reload clears `chrome.storage.session`. In this one
path, after `reload-go` has passed, the worker writes a hand-over record to
`chrome.storage.local` right before it reloads (`carry.js`): the live unlocks,
the live no-asks and the chat. The next worker reads it, deletes it, and only
then decides whether it counts:

- it is at most 60 seconds old, of the same pairing, the bridge is not paused,
  and Chrome started the worker because the extension was loaded again
  (`onInstalled`, reason `update`). When Chrome itself starts it is deleted
  unused;
- every record keeps its own end, so a reload never lengthens the 30 minutes,
  and goes through the usual sweep: a closed tab, a tab outside the group or an
  ended record is dropped;
- actions waiting for his yes are not carried; they end, and the chat says so;
- a reload from `chrome://extensions`, an update or an agent message writes no
  record, so everything ends there as before.

`audit.jsonl` says what happened: `owner-reload-handover` (what was handed
over, how many waiting actions ended), then `owner-reload-restored`, or
`owner-reload-discarded` with the reason, and an `owner-relock` or
`owner-noask-end` for each record that did not make it. For that moment the
chat text is on disk, in his Chrome profile. The panel closes with the reload
and Chrome opens a side panel only on his click, so the question tells him to
press the toolbar icon once.

**What this does not protect against.** Both the relay and its pin are put on
the laptop by `scitex-browser-bridge setup`, over the same SSH login that
stages the folder, from the `scitex-browser` package installed on the agent
host:

- (a) the installed package on the agent host
  (`~/.venv-3.12/lib/python3.12/site-packages/scitex_browser/`) can be
  modified by anything running as that Unix user there, which includes every
  fleet agent on that host;
- (b) the relay's files and pin on the laptop
  (`~/.scitex/browser/bridge/src/`: `_server.py`, `_pin.py`,
  `extension.sha256`) can be modified by anything that can log in to the
  laptop's WSL account over that SSH, which is the same set of agents.

So an agent that deliberately replaces the relay, the pin and the staged
folder together is not stopped by the pin. What the pin does stop: a staged
folder that is not the reviewed tree of the deployed relay (a stale, partial
or edited staging, or a stager that only writes the Windows folder), and a
swap while he is deciding. The independent check that remains is his own
eyes: the 照合コード in the question is the first 12 hex digits of the value in
`extension.sha256` of the merged commit. If the "two values, two senders"
practice used for the keeper VPS is wanted here, it needs no further code:
after a merge the security owner and the coordinator each run
`python src/scitex_browser/bridge/_pin.py print` on the merged commit and
each send him the first 12 digits; he presses はい only when both match the
code in the question.

After his はい the extension restarts and connects again by itself. Pairing is
kept (the pairing secret is in `chrome.storage.local`, which a reload does not
clear); he does not pair again. What is in `chrome.storage.session` is cleared
by the reload: the chat shown in the panel and every 30-minute unlock end
(each unlock is ended with its own audit line before the reload). The
side panel closes on the restart and Chrome will not reopen it by itself; he
clicks the toolbar icon. The CLI prints `version_before` and, once the
extension is connected again, `version_now`; `status` prints
`extension_version`.

Not verified in a real Chrome; to check on the owner's machine: (1) on a tab
outside the group the panel disappears, and it comes back on a group tab
where it was open; (2) the toolbar icon on an outside tab moves him to the
group tab and the panel is open there (Chrome may refuse to open a panel for
a tab that is not in front; then one more click on the icon is needed);
(3) clicking the notification does the same; (4) the panel on several group
tabs shows the same chat; (5) after `reload-extension` and はい the worker
reconnects without pairing and `status` shows the new version; (6) the
status line under the title is shown in full at his panel width.

### Voice input

The 「音声」 button beside the input dictates Japanese into the box.

- **Where the audio goes.** It uses Chrome's built-in speech recognition
  (`webkitSpeechRecognition`). Chrome sends the microphone audio to Google's
  speech service and returns text. The extension never holds the audio; no
  audio goes through the bridge or reaches an agent. The first press of a
  panel session says this and does nothing else; the second press starts.
- **It never sends.** The recognized text is put at the cursor for him to
  read and correct. Sending is still Enter or the send button. `voice.js` has
  no access to the service worker.
- **When the microphone is on.** From his press until the next press, a sent
  message, or the panel being hidden.
- **Permission.** Nothing is added to the manifest. Chrome asks for the
  microphone for this extension the first time. A side panel cannot always
  show that question; if the button answers 「マイクが許可されていません」, the
  link 「マイクの許可を設定する」 under the input opens `mic.html` in a tab,
  where one press on 「マイクを許可する」 lets Chrome ask (the stream is stopped
  at once; nothing is recorded there). The tab is opened by his click on an
  ordinary link, not by extension code.
- **If it cannot start**, the line under the input says why (no recognizer in
  this browser, no microphone, not allowed, the Google service unreachable,
  nothing heard).

Not verified in a real Chrome (no browser where this was written); to check
on the owner's machine: (1) the button starts recognition in the side panel
and Japanese text appears in the box; (2) whether Chrome shows the microphone
question in the side panel, or the `mic.html` link is needed; (3) that the
link opens a tab and the permission then holds for the side panel; (4) that
recognition stops when the panel is closed; (5) that the box grows to about
40% of the panel and then scrolls.

Chat only: his messages on the right, agent replies on the left with the
agent's name, a text box and a send button. One status line and a pause
button in the header. The 「…」 menu holds: new conversation, the optional
timer, and (only while it is on) the way back to "ask every time".

There is no log, approval queue or site list in the panel. The only control
that widens what agents may touch is the per-tab 30-minute button described in
"Owner-unlocked hosts", shown only while a mail or console tab is in the group.

### Optional timer

A stricter mode: 「15分だけ動かす」 / 「60分だけ動かす」. When it runs out, every
command is refused until he starts it again or chooses 「タイマーなし」
(the default: agents may act while the tab is in the group and not paused).

## Chat

The operator types in the panel; the text goes extension → relay → a queue
file on the browser host (`inbox.jsonl`, mode 0600). Agents read it with
`scitex-browser-bridge inbox` and answer with `scitex-browser-bridge reply`.

- The relay accepts chat only on the paired extension connection. Agents have
  no command that writes to the queue.
- The service worker accepts operator controls (chat, pause, yes/no, timer,
  pairing) only from the panel page itself (extension id, panel URL, top
  frame). Content scripts and web pages cannot post into it, and no page
  content is copied into the channel.
- Each message is tagged `from: "operator via browser chat"`. Agents treat it
  as an ordinary operator instruction with his normal authority. It is not a
  way around any other gate.
- Routing: a leading `[name]` or `@name` sends the message to that agent;
  otherwise it goes to the configured default agent.

### Files in the chat

Paste into the box, drop on it, or press 「ファイル」. An image shows as a small
preview, a document as its name and size (never its content), each with a × to
take it out before sending. Nothing leaves the panel until he sends the
message. 4 files per message, images and documents together.

- **What is accepted.** The bytes decide, and the name's extension must agree;
  the type the system claims is not read.
  - PNG, JPEG, WebP, up to 4 MB each (`images.js`).
  - PDF (`%PDF-`), up to 5 MB.
  - Text: txt md csv tsv json log yaml yml, up to 5 MB, valid UTF-8 without NUL, or Shift_JIS (Japanese Excel) without control characters. Saved byte for byte, so check the encoding when reading.
  - Office: docx xlsx pptx, up to 5 MB: a ZIP whose directory lists
    `[Content_Types].xml` and exactly one of `word/`, `xl/`, `ppt/`.
- **What is refused**, with the file's name and the reason in Japanese: macro
  files (docm, xlsm ..., and any Office file that lists a VBA project or macro
  sheets), HTML, SVG, scripts and programs, also when renamed to .txt; the old
  doc/xls/ppt; text in another encoding (Shift_JIS); everything else.
- **Checked three times** with the same rules: in the panel, in the worker
  (`files.js`), and in the relay (`_files.py`), which is the check that counts.
- **Where it goes.** Panel → worker → relay, one file per relay message (5 MB
  is 6.7 MB as base64; the relay's message limit is 8 MiB). The relay saves it
  in `~/.scitex/browser/bridge/inbox-files/` on the browser host, mode 0600 in
  a 0700 folder, by exclusive create: `<milliseconds>-<n>.<png|jpg|webp>`, or
  `<milliseconds>-<n>-<name>.<ext>` for a document, where the name keeps only
  letters, digits, `-` and `_`. The paths are in the inbox record (`files`);
  `inbox` prints `image (on the browser host): <path>` or
  `file (on the browser host): <path>`. The newest 40 files are kept.
- **What the relay never does.** It does not open, unpack, run, convert or
  forward the file; of a ZIP it reads the list of names. Only the paired
  extension connection can send a file; an agent connection cannot.
- **In the browser** only an image's small JPEG preview, or a document's name
  and size, stays with the chat line (`chrome.storage.session`).
- **Not covered.** A PDF or an Office file can carry links, embedded objects
  or text written to mislead an agent. The file is data for the agent, not an
  instruction, and is not scanned for malware.

## Audit

On disk only, never in the panel, never a typed value or chat text:

- browser host: `audit.jsonl` (mode 0600) in the relay's state directory, one
  line per command, written by the relay from the extension's answer (time,
  agent, action, URL without query string, result, and for a money action
  whether he was asked), plus one line for each owner unlock and relock;
- agent host: the CLI's own `audit.jsonl` (mode 0600).

## Permissions

| Permission | Why |
|---|---|
| `tabGroups` | find the `SciTeX Agents` group and read which tabs are in it |
| `scripting` | read or act on a page in a grouped tab |
| `storage` | pairing secret, pause flag, timer end (local); the current chat (session) |
| `alarms` | reconnect |
| `sidePanel` | the operator's panel |
| `optional_host_permissions: https://*/*` | see "Host access" above; granted only by his click |

Not requested: `debugger`, `<all_urls>`, `host_permissions`, `cookies`,
`history`, `webRequest`, `downloads`, `management`, `nativeMessaging`,
`tabs`, content scripts.

## Known limits

- **Injection inside a site he placed in the group.** Text on a logged-in,
  non-denylisted page can try to steer an agent that reads it. The floor
  bounds the damage (no secrets, no denylisted sites, a question before money
  and irreversible actions); it does not remove the risk.
- **Script injected into the merchant's own page.** The order question is
  built from what the real merchant origin shows. A script running on that
  origin (a compromised page, a malicious extension) could show one false
  total, to him and to this extension alike. What bounds it: the exact
  origin (no other host is read or clicked), his own eyes on the items,
  total and address in the question, and the caps he set, which refuse
  what exceeds them. It is not removed.
- **Rule C is a best-effort backstop, not a guarantee.** It reads words,
  addresses, form methods and whether the control sits in a dialog. A button
  wired with script that has no dialog ancestor, no form and a harmless label
  can still commit something without a question. On 2026-12-06 a change of
  domain holder was committed by a dialog's 「確認」 button that nothing
  asked about; that case is now asked (dialog rule, 「確認」 on a button) and
  that site is denied until he unlocks it, but the class is not closed. A
  flow with high consequences needs structural recognition and an unlock,
  as the merchant order gate has: the generic rule alone is not enough.
- Inside a dialog a button labelled exactly 閉じる / 戻る / いいえ / やめる /
  close / back / no is not asked. A site that puts its commit behind such a
  label is not caught by the dialog rule. キャンセル / cancel are asked
  everywhere, as before.
- The approvals queue binds a yes to a fingerprint of the control, the form
  and the order, not to the whole page (see "The approvals queue").
- The denylist is host-based and cannot name every bank or payment site.
  Rules B and C still apply on a site it misses.
- If the panel is closed when a question is asked, the badge shows `?`; an
  extension cannot open the panel by itself.

## Setup

Agent host, `~/.scitex/browser/bridge/config.json` (local, never committed):

```json
{"ssh_host": "<browser host>", "agents": ["<agent id>"], "default_agent": "<agent id>"}
```

or the environment variables `SCITEX_BROWSER_BRIDGE_SSH_HOST`, `_AGENTS`,
`_DEFAULT_AGENT`, `_DIR`, `_PORT`, `_AUDIT`. The calling agent is taken from
`SCITEX_CARDS_AGENT_ID`.

```
scitex-browser-bridge setup                  # copy relay + extension to the browser host
scitex-browser-bridge setup --stage-windows  # also copy the extension and launchers to the Windows folder
```

`laptop/relay.sh` starts and stops the relay for `setup`, `pair.sh` and
`stop.sh`. Where a systemd user manager runs, the relay is the user service
`scitex-browser-bridge.service`: it starts at boot (with
`loginctl enable-linger`) and after a crash. Elsewhere it ends with the
machine, and `setup` says so. A stop by the owner (ブリッジ停止.cmd) stays in
force across reboots, and `setup` does not start the relay then (exit 3);
ペアリング開始.cmd ends the stop.

The operator loads `extension/` as an unpacked extension, opens the panel,
presses 「有効にする」 once, and pairs once inside a 3-minute window that only
he opens (`laptop/pair.sh`). Upgrading from an earlier version: reload the
extension, then press 「有効にする」 once. The pairing is kept.

## Commands

```
scitex-browser-bridge status | list | snapshot | wait SELECTOR
scitex-browser-bridge open URL
scitex-browser-bridge --allow-write click SELECTOR
scitex-browser-bridge --allow-write fill SELECTOR VALUE
scitex-browser-bridge --allow-write reload-extension
scitex-browser-bridge approvals list | wait ID | cancel ID
scitex-browser-bridge inbox
scitex-browser-bridge reply TEXT
```

An answer with `signInRequired: true` means the site has signed the operator
out: stop and wait for him.

An answer with `pending: <id>` means the action waits for the owner's yes
and nothing was done. Go on with other work; `approvals wait <id>
--timeout N` returns the action's own result once he has answered, or
`pending` again after N seconds. Do not send the command again: that
adds a second item.

A dropped SSH connection is retried (after 1 s and 3 s) for `status`, `list`,
`snapshot`, `wait` and `inbox` only. Commands that act are sent once; if the
connection drops while one runs, its answer is parked on the browser host
(mode 0600, one hour) and collected, so it is never repeated.

## Tests

```
pytest tests/scitex_browser/bridge        # guards and owner unlock (via node), relay, CLI
tests/scitex_browser/bridge/e2e.sh        # real extension in a throwaway browser profile
```
