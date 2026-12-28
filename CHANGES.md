# Changes

**The app is now called Artilo.** Deploy the Firestore rules with this version (`scripts/release.sh 1.3.1 "Artilo"` does it).

### 1.3.1
- **Dashboard report**: pick a period (this month, last month, last 30 days, this year, last year, or custom dates) and download it as **Excel** (Summary + Requests sheets), **CSV** or **PDF**. Refresh is now an icon next to them.
- **Requests list**: **Request files** and **Output** are separate columns; request files show one icon per version (v1, v2, v3, newest highlighted).
- **Picking a folder**: if you pick a SKU folder itself (files directly inside, folder named with the SKU code), the app now uses the folder name as the SKU code. Loose files mixed with SKU folders get a clear message saying which folder and what to do.
- Buttons and inputs are flat (no shadows). The app version shows at the bottom of the side menu.

### New look
- New name and logo (**Artilo**), new tab icon, Inter font throughout, cleaner buttons, cards, tables and pop-ups.
- **Dark mode**: the moon/sun button at the top switches it; the account menu has Light, Dark and Auto (follows the computer).
- Drawing-tool animations (pencil, brush, pen, ruler) while the app loads, signs you in or out, and saves a request, new files or a ticket.

### Requests list
- New columns: **Type of work** (tags; hover “+2” to see all), requester with avatar and a **copy email** button, **Dates** (raised / due, overdue in red), **Status** with a progress bar, **Files** as icons.
- Hover the **note icon** next to a subject to read the full instructions; hover the red line under On hold for the full reason.
- Click a request's **name** for a new details pop-up: status, progress, type of work, instructions, people, files (all versions) and SKUs, plus **Report a problem**.
- On hold requests show a **Fix** button for the requester.

### Request files are versioned
- Files you upload go into `<request folder>_v1`. When you fix a request (e.g. the editor asked for better images), **Upload new files** saves them as `_v2`, `_v3`… inside the same request folder. Earlier files are never overwritten.
- Editors see the newest version marked **latest** (in the list, the details and the emails). History shows “New files”, and the editor gets a notification.
- After fixing a request on hold, **Resume work now** is offered straight away.

### Other changes
- **Instructions are optional** when raising a request.
- **Notifications open the right page**: a request opens Requests with its details; a ticket opens Help & support with the ticket.
- **Tickets can name a related request**; admins open it from the ticket with **Open request →**.
- **App guide is a PDF for your role** (Contributor, Editor or Admin), covering your work and how you work with the other roles.
- **Users page**: totals at the top, **Add several…** (paste many emails), **Never signed in** filter, sort by name / last sign-in / role, **Export CSV**, avatars and copy-email.

## 1.2.0 — 2026-12-17
**Deploy the Firestore rules and indexes with this version** (`scripts/release.sh` does it, or `firebase deploy --only hosting,firestore:rules,firestore:indexes`).

### New layout and Dashboard
- **Sidebar menu** on the left (Dashboard, Requests, Help & support, Users for admins, App guide). The button at its bottom collapses it to icons; the choice is remembered. On smaller laptop screens it starts collapsed so the requests table has room. On phones it opens from the ☰ button.
- **Dashboard** (the first page after sign-in): totals for Open, In progress, On hold, Overdue and Completed (last 30 days) — click a total to open that list; **Needs attention** (overdue or due within 3 days); **Team workload** for admins, **Assigned to me** for editors, **My requests** for contributors; a weekly chart of requests raised and completed (hover for numbers, or **View as table**); and **Recent updates**.

### Help & support (replaces Help & feedback, My feedback and the Feedback page)
- One **Help & support** page for everyone: **New ticket** (Problem, Suggestion or Question, with a subject), and a list of tickets with status, number of replies and last update.
- Each ticket opens as a **conversation**: the person who raised it and the admins can reply as often as needed. Admins can **Reply and resolve**, **Mark resolved** or **Reopen**; a reply from the owner reopens a resolved ticket.
- Admins also see **All tickets**, with a count of open ones on the sidebar.
- The support contact **dharishkumar.k@bigbasket.com** is shown as an email tag (click to email, or the copy button). To change it, add `export const SUPPORT_EMAIL = "someone@bigbasket.com";` to config.js (optional).
- Error messages still have a **Report** button: it opens a new ticket with the message filled in.

### Notifications (bell next to "Raise request")
- **Bell** icon with the number of unread notifications (also in the browser tab, e.g. "(3) Image Editing Requests").
- Sent after every request action (raised, started, put on hold, uploaded, completed, edited, deleted, restored) and every ticket update (new ticket, reply, resolved, reopened). A new request goes to all **Editors and Admins**; other request updates go to the **requester, the assigned editor and the Admins**; ticket updates go to the other side of the conversation. The person who acted isn't notified.
- **A pop-up appears for each new update**; click it (or the item in the bell list) to open the right place: the request's details, or the ticket. **Mark all as read**. Cleared after 30 days.

### Requests list
- **Edit** and **Delete** are now icon buttons (pencil and bin) next to the action buttons. The **History** column has its heading.
- Hover the requester's email to see a **copy** icon.
- Request details have a **View history** button.

### Look and feel
- Account menu items use the normal text colour; only **Log out** is red.
- Input boxes show just a coloured border when active (no glow).
- The App guide no longer opens by itself. A small card in the bottom-right corner offers it once ("New here? … View app guide"); close it or open the guide.
- Every dropdown has the same arrow, set in from the right edge.

### App guide and deleted requests
- **App guide** (sidebar and account menu): what Contributors, Editors and Admins can do (your own role marked "You"), how a request moves from Open to Completed, and useful tips.
- Deleting a request still asks for confirmation (type DELETE). It is then kept for **30 days**.
- **Only admins can restore** a deleted request. After deleting, contributors see "saved for 30 days, contact an admin to restore" with a **Contact admin** button that opens a support ticket already filled in. The Deleted filter is shown to admins only.
- **A request an editor is working on can't be deleted.** The requester (and Admins) still see **Delete**: it explains that "<editor> has started work, so it can't be deleted now" and offers **Put on hold instead** with the reason filled in ("Not needed any more. Please stop work…"). The editor gets a notification, and a **Delete now** button appears once it's on hold.
- **3 days before removal** (day 27), admins see a reminder bar ("… will be removed permanently on <date>") and the admins are emailed once.
- **After 30 days**, the request, its SKU list and history are **removed permanently** the next time an admin opens the app. Only requests someone deleted are affected; active and completed requests are never removed. Drive files are kept. Each removal is recorded in `purgeLog` (admins only).
- The Deleted view shows when each request was deleted and when it will be removed.
- **Automatic sign-out after 2 hours without activity**, with a 2-minute warning and a "Stay signed in" button. Never during an upload. A session reopened after 2 hours is signed out too.

### Users page
- Search by name or email, and filter by Admins, Contributors, Editors or No access (with counts).
- Tick several people (or everyone shown) to **change role**, **remove access**, **give access back**, or **delete them from the list** in one go. Deleting asks you to type DELETE; their names stay on past requests.
- You can't select or change yourself, and the app won't let the last Admin with access be removed.

### Versions and deployment
- App version in `public/version.json`, shown in the account menu. Open tabs show a **"new version available"** bar after a release.
- `scripts/release.sh` (version, changelog, Git tag, deploy) and `scripts/preview.sh` (temporary test address). See `RELEASE.md`.

### New Firestore collections
`feedback` (support tickets) with `replies`, `settings` (admin and editor email list), `purgeLog`, `notifications`. New field on requests: `purgeReminderAt`. Admins can now delete documents in `users` (not their own).

## 1.1.0 — 2026-12-16
### Bugs fixed
- **Priority was saved wrong.** The form offered Low / Medium / High, but only Normal / High / Urgent were saved, so Low and Medium silently became Normal. Priority is now Low / Normal / High / Urgent everywhere (form, table, details, history, email).
- **Admins couldn't add Editors.** The live `public/index.html` had no "Editor" option on the Users page; the updated copy had been saved by mistake as `public/js/index.html`. Merged and the stray file removed.
- **Output folder link was invisible** in the table (an empty link). It now shows "Output folder".
- **The app could stay on a spinner forever** if the Excel library's site (cdn.sheetjs.com) was slow or blocked. The library now loads only when a sheet is used. If the app can't start at all, people see "We couldn't load the app" with a Refresh button.
- **Unsafe links.** A pasted "Google Sheet link" was stored exactly as typed, so a crafted link could run script when others clicked it. Only clean `https://docs.google.com/spreadsheets/d/<id>/edit` links are stored now, and every link shown (sheets, Drive, attachments, emails) must be http(s).
- Opening a request from an email link, the SKU search, and the edit / upload / details popups could fail silently or spin forever on an error. Each now shows a clear message.
- Logging out left the previous person's filter and table on screen for the next person. Now cleared.
- Pressing Esc with two popups open closed both. Now it closes only the top one.
- Adding someone who's already in the Users list silently changed their role. Now it tells you to change the role in the table.
- Due date could be set in the past when raising a request.

### Error messages
- All technical messages (Firebase, Google Drive, Gmail, network) are replaced by plain ones that say what to do. The technical detail goes to the browser console only, tagged `[ImageRequests]`.
- "Email failed" in History now says why, in plain words, with a "Send email" button.

### UI
- Browser pop-ups (`confirm` / `prompt`) are replaced by in-app dialogs. Delete still asks you to type DELETE.
- Request form: asks before discarding typed work (Esc, ×, Cancel, click outside), highlights empty required fields, and scrolls to the error.
- Requests table fits on a 1280px laptop screen without sideways scrolling (Subject + instructions and Files + output are merged into single columns). On phones, each request is shown as a card.
- Fixed misaligned "Add files" and "Choose file" buttons, the "Total" box, and the search box. Added a search icon and a "Press Enter to find a SKU code" hint.
- Toasts can be closed, don't repeat, and errors stay longer. Keyboard focus outlines, a favicon, and screen-reader labels added.
- Singular/plural fixed everywhere ("1 SKU", "1 image" instead of "1 SKUs", "SKU(s)").
- Field names in History and emails are readable ("Due date: 20 Dec 2026 → 10 Dec 2026" instead of "dueDate: 2026-12-20").

### Hosting
- `firebase.json`: added security headers (no framing, nosniff, referrer policy). `.log` files are never deployed.
- `firebase-debug.log` and `.DS_Store` files removed; a `.gitignore` was added.

### Config
No new settings. `js/config.js` stays exactly as it is.
