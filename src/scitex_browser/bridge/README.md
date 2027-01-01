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
| A | **Denylist.** Banking, payment, password-manager and sign-in-provider sites (tier 2) are refused on every command, though the tab sits in the group. Shared webmail and console tabs follow the ordinary tab rules. The chat shows one line with the reason. | `denylist.js`, `authorize()` in `guard.js` |
| B | **Secret fields.** Password, one-time-code and payment-card fields are never read and never filled; their values are `[HIDDEN]` in snapshots. Card-shaped numbers and labelled account numbers are masked in page text. A field named like a user name (`login`, `user id`, `user name`, ログイン) is a credential too, with one narrow exception since 0.4.9: a plain text input whose names match nothing else in the secret list, with no credential `autocomplete`, on a page that has no password input at all (hidden ones counted) and whose address is not a sign-in address, is an ordinary field (a public form asking for a "GitHub username"). Member, account and customer numbers, codes and card fields stay secret everywhere. Ordinary fields on a page with a password box can be filled, selected or checked within the operator’s tab permissions. Passwords and login credentials stay protected. | `FIELD_RULES`, `sensitiveField()`, `page.js` |
| C | **Money, sending, publishing and irreversible actions** (pay, buy, apply, confirm, cancel, delete, transfer, renew, change of holder, any POST form submit, any button inside a dialog that is not plainly its way out, …; Japanese and English words on the element, and the address behind a link or a navigation) ask with **one yes/no line in the chat** outside a matching delegation. Unanswered for 120 seconds means no. | `confirmReason()` |

The operator shares a tab by putting it in the group. The Bridge still
enforces the site and field rules above. A registration form can accept a
new account ID marked `autocomplete=username` when the same form sets a new
password. Sign-in IDs remain protected.

The operator can delegate selected sites for 30 minutes from the side panel.
Agents must get the operator’s instruction before buying, sending or publishing,
including while the tool skips its confirmation for a selected site.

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

The operator signs in. Since 0.4.20, ordinary fields such as a name,
address, phone number, contact email, selection or checkbox can still be
edited within the operator’s tab permissions. Login credentials and payment
fields stay protected. The operator still approves a sign-in button press.

A password field seen by the Bridge stays masked if the page shows it or
replaces it with a field that has the same name, ID or value. Comparisons
stay in the tab. Text fields named `pass` or `pw` are also masked. A password
shown before the Bridge sees it needs another password marker. Page text also masks remembered passwords. Short values are masked in
standalone or password-labelled text.

The page receives input and change events when you edit a field. The Bridge
checks the result after page handlers run and reports rejected or reformatted
values. You can select an option by its value or displayed label. The Bridge
holds form submissions on password pages during the edit and briefly afterwards, and reports
when it stops one. Direct page requests such as `fetch` and submissions after
that brief window are outside this protection.
The hold cannot block a saved or iframe-native form.submit() or navigation through location.href.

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
  box, outside any form). The sign-in exception applies only to controls
  associated with a single password box.
- A snapshot of a sign-in page masks field values. Approval questions
  keep protected field values out of the panel. Other buttons on a sign-in
  page remain for the operator.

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
- **The question.** Outside a matching delegation, each order gets its own item in the queue; no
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

## Delegate selected sites for 30 minutes

The side panel lists eligible sites in **SciTeX Agents** once, with every box
checked initially. Uncheck any site you want to leave out and press
「全部任せる」. 「やめる」 ends the delegation early. Chrome restart or relay
reconnect also ends it.

- Agent-opened tabs in the group can be operated. They skip confirmation only on sites the operator checked.
- Navigating to an unchecked site restores confirmation. The new site appears in the panel and can be checked for the time left. Returning to a checked site restores its delegation.

With a current delegation, `save-pdf` saves a shown PDF or a supported
same-site PDF link to Downloads. `capture-page` scrolls a shared page to load
it and saves one PNG to Downloads without printing. Both return the filename.
Update the extension and relay together.

Use 「画面の写しを許可」 once to grant the optional Chrome screenshot permission.
The Bridge brings the shared tab forward, joins up to two frames per second
and reports the elapsed seconds and filename. It restores the previous tab
when the operator has not switched away. The Bridge masks editable controls,
embedded frames, videos, canvases and known displayed password values before taking the PNG.
The capture is discarded if the tab or document changes. Very large pages
are refused. Scrollable panels and lists that remove off-screen content
can leave content out of the image.

The Bridge checks the visible link, form and frame destinations it can
identify before skipping a confirmation. Scripts that send their own
requests do not declare their destinations to the Bridge.

`status` lists the active sites and expiry times. Use
`scitex-browser-bridge --timeout 120 watch` to wait for a new permission.

## Page controls and files

| Action | Command |
|---|---|
| Switch to a shared tab | `--allow-write --tab TAB_ID switch-tab` |
| Close a tab opened by your agent | `--allow-write --tab TAB_ID close-tab` |
| Go back to a readable entry on the same origin | `--allow-write back` |
| Scroll and use page navigation keys | `--allow-write scroll PIXELS`, `--allow-write key PageDown` |
| Select an option or run the page’s hover handlers | `--allow-write select SELECTOR LABEL`, `--allow-write hover SELECTOR` |
| Set an agent-side document or image on a file input in a delegated same-origin form | `--allow-write upload SELECTOR LOCAL_FILE` |
| Save a supported direct file link | `--allow-write download SELECTOR` |
| Open Chrome’s print preview | `--allow-write print-page` |

When Chrome blocks a receipt popup, the click reports that no file arrived.
A script-only button that does not expose a file address can require manual
download. Hover sends page events. CSS-only hover effects depend on the
physical pointer. Keys are limited to page navigation, and file selection
takes a file supplied by the agent.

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

Only agents on the allowed-agent list may run `scitex-browser-bridge setup`.

See [setup and operation](SETUP.md) for installing, reloading and using the Bridge.
