# Work Notes

A standalone phone-first prototype for turning a spoken work recap into reviewed time entries. No account, subscription, or assistant connection is needed to run the app. The samples are invented. No work logs or raw voice notes are included.

Version 3 fixes two reported issues: long dictated paragraphs without punctuation now split into separate entries (compound durations like "1 hour 15 minutes" stay together, and "the rest"/"remainder" lines still resolve against a stated workday window), and the Google Sheets connection quotes sheet-tab names in every request (names with spaces are rejected with HTTP 400 otherwise) and says when an error came from something between the app and Google, such as a network filter, instead of from Google itself.

Version 2 adds optional start and end times and an optional project on each entry, and can copy reviewed entries to your own private Google Sheet so your computer and phone share one log. The sheet also adds daily and weekly totals and a July–June fiscal-year view with expected versus actual hours and time off. Everything still works without the sheet: with no sign-in, entries save only in the browser, exactly as before.

## Try it on a computer

Unzip the folder. Open `index.html` in Chrome or Firefox to try a sample, or run `python3 -m http.server 8000` in the folder and visit `http://localhost:8000/` for the full local browser test. Localhost is treated as secure for microphone access. Use the same browser and address for your saved log.

1. Pick the work date. Try **Correction and remainder**, or enter your own transcript.
2. Tap **Suggest entries**. Review, edit, split, remove, or add rows before saving. Start and end times fill in from clear clock ranges; setting both fills the minutes for you. Breaks are saved as non-work and counted separately.
3. Tap **Save reviewed entries**. **Week** shows Sunday to Saturday, the same weeks as the sheet. Use the arrows for other weeks, edit saved entries, or export all entries to CSV. CSV is a readable backup; this prototype does not import it.

## Share one log across devices (optional)

The **Share** tab connects the app to Google Sheets. After a one-time setup (about 10 minutes, in the separate setup guide, which enables the Google Sheets and Google Drive APIs in your own Cloud project), sign in and tap **Create my sheet**: the app creates a spreadsheet named **Work Notes log** in your Drive and fills in its full structure. The app requests Google's per-file Drive permission (`drive.file`), so it can only see and change that one spreadsheet it created — it cannot read or touch any other file in your Drive or account. Reviewed entries copy to the sheet's **Entries** tab when you save, and **Sync now** pulls in entries saved on your other devices. Entries saved while offline or signed out are marked **not yet synced** in the Week view and upload on the next sync. Deleting an entry deletes its sheet row on the next sync. Sign-in happens on Google's own page and expires after about an hour — the app renews it or asks you to sign in again.

The created sheet adds:

- **Entries** — one row per time entry: date, minutes, optional start/end, category, optional project, note. The app writes this tab; the other tabs read it.
- **Daily** — every day of the fiscal year with work hours, break hours, and entry counts.
- **Weekly** — per-category totals for each week, labeled by the Saturday that ends the week.
- **Time off** — record vacation days, personal hours, and holidays here; the fiscal year tab counts them.
- **Fiscal year** — July 1 to June 30, one row per week (52 or 53 as the year needs): actual versus expected work hours, vacation days and personal hours from the Time off tab, surplus/deficit, and running tallies. Weeks run Sunday to Saturday, matching the existing Year Summary layout, and are labeled by both the Sunday start and the Saturday end. The clipped first and last weeks prorate expected hours by weekday count, and surplus and running columns stay blank for weeks that haven't ended yet, so planned time never reads as already missed.

## Try it on an iPhone

Serve the contents of this folder from a trusted static HTTPS host, open that address in Safari, and allow the microphone if using a voice feature. If you want an app icon, use Safari's Share menu and Add to Home Screen. This package does not set up the host, publish the app, or install anything on a phone. Treat mobile layout screenshots as browser emulation, not a real iPhone test.

- **Dictate**: where the browser exposes speech recognition, speak into the phone and see the text in the transcript box. Browser speech services may send audio off-device, use the network, and vary by browser, locale, and settings. This app does not pick or control that service. If direct dictation fails, use the iPhone keyboard microphone in the transcript box or paste a transcript.
- **Record audio**: captures a separate audio clip for playback or download, where the browser supports it. This does not automatically turn the clip into text. No audio is uploaded by the app. An unsaved clip is lost on reload; download before leaving the page if you need to keep it.
- **Offline**: after a good first load from a supported HTTPS or localhost origin, the app's offline cache can serve the text, review, and log screens. Dictation and sheet sync still require internet, and sync also needs `accounts.google.com`, `sheets.googleapis.com` and `www.googleapis.com` reachable (relevant if the network filters sites; the last is a one-line Drive lookup so a second device can find the sheet). Offline access can disappear if the browser clears the cache.
- **Data**: reviewed entries (date, bucket, minutes, optional start/end, optional project, optional work note) are saved to this browser's storage, and to your own "Work Notes log" spreadsheet once connected. Transcript drafts and recordings are not saved there. Browser storage can be cleared; export what matters.

## What this prototype understands

The 13 buckets are fixed. It recognizes common bucket numbers and phrases, explicit durations, clear clock ranges, certain spoken corrections, explicit breaks, and a remainder if one workday window and enough rows make it calculable. It can split a clear clock range at midnight. It leaves unclear buckets, times, or some dates for review. It does not know which periods overlap or whether the speaker has restated the same work. It won't allocate leftover time without an explicit request in the note, or count a workday window as an extra entry. Check the original transcript and weekly totals before relying on them.

For a production version, the big next test is how well device dictation preserves real-time phrasing and category labels in Safari. If it falls short, consider a separate, explicitly approved recording-to-transcription service. Reliable audio-file transcription and notifications are not included.

## Developer quick check

No dependencies or build step. `node parser.test.js` runs the parser checks against de-identified fixtures. `node sheets.test.js` runs the sheet row-mapping, merge, and workbook-structure checks (the structure is compared cell for cell against the reference template). `index.html`, the styles, and JS files are the full app. Bump the cache name in `sw.js` when deploying changed assets.
