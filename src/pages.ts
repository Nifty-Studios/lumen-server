// Public web pages the stores ask for: the privacy policy, the terms, and a page to delete an
// account without the app (Google Play requires a web link for that). Plain HTML, no scripts,
// no cookies. The contact address comes from LUMEN_CONTACT_EMAIL.

const UPDATED = "8 December 2026";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function contactEmail(): string | undefined {
  return process.env.LUMEN_CONTACT_EMAIL?.trim() || undefined;
}

const contactLine = () => {
  const email = contactEmail();
  return email ? `<a href="mailto:${esc(email)}">${esc(email)}</a>` : "the contact address on Lumen's download page";
};

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Lumen</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; background: radial-gradient(1200px 600px at 70% -10%, #2a2f5a 0%, #0b0c1a 60%); color: #e8e6f0; font: 16px/1.65 system-ui, -apple-system, "Segoe UI", sans-serif; min-height: 100vh; }
  main { max-width: 720px; margin: 0 auto; padding: 56px 24px 96px; }
  h1 { font: 600 34px/1.2 Georgia, "Times New Roman", serif; margin: 0 0 6px; }
  h2 { font: 600 21px/1.3 Georgia, "Times New Roman", serif; margin: 36px 0 8px; }
  p, li { color: #c9c7d6; }
  a { color: #8ab4ff; }
  .muted { color: #8d8aa3; font-size: 14px; }
  nav { display: flex; gap: 18px; margin-bottom: 36px; font-size: 14px; }
  form { background: rgba(255,255,255,0.05); border-radius: 18px; padding: 22px; margin-top: 24px; }
  label { display: block; font-size: 14px; color: #c9c7d6; margin: 14px 0 6px; }
  input[type=email], input[type=password] { width: 100%; box-sizing: border-box; padding: 11px 13px; border-radius: 12px; border: 0; background: rgba(255,255,255,0.08); color: inherit; font: inherit; }
  .check { display: flex; gap: 10px; align-items: flex-start; margin-top: 16px; }
  .check input { margin-top: 5px; }
  button { margin-top: 20px; padding: 11px 18px; border: 0; border-radius: 12px; background: #d0484a; color: white; font: 600 15px system-ui, sans-serif; cursor: pointer; }
  .note { padding: 14px 16px; border-radius: 14px; background: rgba(255,255,255,0.06); margin-top: 18px; }
  .bad { background: rgba(208,72,74,0.18); }
  .good { background: rgba(80,180,120,0.18); }
</style>
</head>
<body><main>
<nav><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/account/delete">Delete an account</a></nav>
${body}
</main></body>
</html>`;
}

export function privacyPage(): string {
  return page(
    "Privacy policy",
    `<h1>Privacy policy</h1>
<p class="muted">Last updated ${UPDATED}</p>
<p>Lumen is a notes, tasks and writing app made by Nifty Studios. It is built to keep your notes on your own devices first. This page says what leaves your device, why, and what you can do about it.</p>

<h2>The short version</h2>
<ul>
<li>No ads, no analytics, no tracking, no telemetry. We don't sell or share your data.</li>
<li>Without an account, nothing you write leaves your device.</li>
<li>With an account, your notes sync through our server so your devices (and the people you share with) get them.</li>
<li>You can export everything and delete your account at any time.</li>
</ul>

<h2>What we keep when you have an account</h2>
<ul>
<li><strong>Your account:</strong> name, email address, and your password as an argon2id hash (we never store or see the password itself).</li>
<li><strong>What you sync:</strong> pages, notes, tasks, calendar events, writing projects and their settings, so they reach your other devices. They are stored on our server as the changes your devices send.</li>
<li><strong>Files you add</strong> (PDFs, Word documents, images): stored in private cloud storage and only given to people who can open the page they belong to.</li>
<li><strong>Sharing and people:</strong> who you share workspaces and pages with, friend requests, invitations to email addresses, and notifications about them.</li>
<li><strong>Your profile, if you give it:</strong> your birthday (for a birthday greeting) and which parts of Lumen you use (Tasks, Notes, Writing).</li>
<li><strong>Your personal dictionary:</strong> words you add to the spellchecker and their meanings.</li>
<li><strong>Signed-in devices:</strong> a device name and when it was last used, so you can see and end sessions. Each device holds a random token; we keep only a hash of it.</li>
</ul>
<p>Your synced notes are protected in transit (HTTPS) and access-checked on every request, but they are not end-to-end encrypted: our server can read them in order to sync and share them. We only access them to run the service, or when the law requires it.</p>

<h2>What stays on your device</h2>
<ul>
<li><strong>Your location.</strong> Lumen can use it to draw the real sky and weather. It is never sent to our server. To get the weather, your device sends rough coordinates directly to <a href="https://open-meteo.com/">Open-Meteo</a>, a free weather service, about every 15 minutes while Lumen is open. You can turn location off and pick a sky mood instead.</li>
<li>Your settings, appearance, sky and theme choices.</li>
<li>Your whole local database (everything works offline).</li>
</ul>

<h2>The AI connection (optional)</h2>
<p>If you create an AI link in Settings and add it to an AI assistant (for example Claude), that assistant can read, search and change your notes through the link. What it does with them is covered by that provider's own privacy policy. You can revoke the link at any time.</p>

<h2>Services we use</h2>
<ul>
<li><strong>Fly.io</strong> hosts our sync server and its database.</li>
<li><strong>Cloudflare R2</strong> stores the files you add, and serves the app downloads.</li>
<li><strong>Open-Meteo</strong> provides the weather (coordinates only, sent by your device).</li>
<li><strong>Google Play</strong> and the <strong>Apple App Store</strong> distribute the apps under their own terms.</li>
</ul>
<p>Our hosting providers see technical information such as IP addresses when your device connects. We use IP addresses for a short time, in memory, to slow down repeated failed sign-ins.</p>

<h2>How long we keep it</h2>
<p>As long as you have an account. When you delete your account, everything listed above is deleted from our server straight away: the account, your sessions, your friends and notifications, your dictionary, and every workspace you own with all its pages and files. Copies may remain in our hosting provider's automatic backups for a few days until those expire. Pages you wrote in someone else's workspace stay there, as part of their workspace.</p>

<h2>Your choices and rights</h2>
<ul>
<li><strong>See and take your data:</strong> Settings › Backup exports everything as Markdown and a full history.</li>
<li><strong>Delete your account:</strong> in the app (Settings › Account › Delete account) or on <a href="/account/delete">this page</a>.</li>
<li><strong>Use Lumen without an account:</strong> choose "Later" when asked to sign in; nothing is sent.</li>
<li>Depending on where you live, you may have more rights (such as correction or objection). Write to us and we'll help.</li>
</ul>

<h2>Children</h2>
<p>Lumen is not made for children under 13, and we don't knowingly collect data from them. If you think a child has made an account, tell us and we'll delete it.</p>

<h2>Changes</h2>
<p>If this policy changes, we'll update the date at the top, and tell you in the app if the change matters.</p>

<h2>Contact</h2>
<p>Questions or requests: ${contactLine()}.</p>`,
  );
}

export function termsPage(): string {
  return page(
    "Terms of use",
    `<h1>Terms of use</h1>
<p class="muted">Last updated ${UPDATED}</p>
<p>These terms apply when you use Lumen, the app made by Nifty Studios, and its sync service. By using them you agree to these terms.</p>

<h2>Your content</h2>
<p>What you write and add to Lumen is yours. To run the sync service we store it and send it to your devices and to the people you share it with. That is the only use we make of it.</p>

<h2>Your account</h2>
<p>Keep your password to yourself; you are responsible for what happens under your account. Lumen can't send password-reset emails yet, so keep your password somewhere safe. You can delete your account at any time.</p>

<h2>Fair use</h2>
<p>Don't use Lumen to break the law, to harm or harass people, to store or share content you have no right to, or to attack, overload or get around the security of the service. We may suspend accounts that do.</p>

<h2>Sharing</h2>
<p>When you share a workspace or a page, the people you share it with can see it (and change it, if you let them), and keep the copies their devices already have even after you stop sharing.</p>

<h2>The service</h2>
<p>Lumen works offline and keeps your notes on your devices; the sync service is offered as is. We work to keep it running and your data safe, but we can't promise it will always be available or free of errors. Keep backups of anything important (Settings › Backup). We may change or stop features, and will tell you in the app before we stop the sync service.</p>

<h2>Liability</h2>
<p>To the extent the law allows, Nifty Studios is not liable for indirect or consequential losses, or for lost data, arising from your use of Lumen. Nothing in these terms limits rights you have under consumer law that can't be limited.</p>

<h2>Changes</h2>
<p>We may update these terms. If a change matters, we'll tell you in the app; using Lumen afterwards means you accept the new terms.</p>

<h2>Contact</h2>
<p>${contactLine()}</p>`,
  );
}

export type DeleteFormState = { kind: "form" } | { kind: "error"; message: string; email?: string } | { kind: "done" };

export function deletePage(state: DeleteFormState): string {
  if (state.kind === "done")
    return page(
      "Account deleted",
      `<h1>Your account is deleted</h1>
<div class="note good">Your account and everything our server kept for it are gone. Devices that were signed in will sign out the next time they connect; the notes already on them stay there, as your own copy.</div>
<p class="muted">If you change your mind, you can make a new account at any time.</p>`,
    );
  const email = state.kind === "error" ? (state.email ?? "") : "";
  return page(
    "Delete an account",
    `<h1>Delete your Lumen account</h1>
<p>This deletes your account and everything our server keeps for it: every workspace you own, with all its pages and files, your sessions, friends, notifications, dictionary and profile. People you shared with lose access to your workspaces. It can't be undone.</p>
<p>Notes already on your devices stay there. To keep a copy of everything, use Settings › Backup in the app first.</p>
<p class="muted">You can also do this in the app: Settings › Account › Delete account.</p>
${state.kind === "error" ? `<div class="note bad">${esc(state.message)}</div>` : ""}
<form method="post" action="/account/delete">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="email" required value="${esc(email)}">
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required>
  <div class="check"><input id="confirm" name="confirm" type="checkbox" value="yes" required><label for="confirm" style="margin:0">I understand this deletes my account and my workspaces for good.</label></div>
  <button type="submit">Delete my account</button>
</form>`,
  );
}
