/**
 * The three small pages Better Auth's OAuth flow sends a person to while they
 * connect the server from Claude or ChatGPT:
 *   /sign-in          sign in or create an account (email and password)
 *   /select-company   choose which company this connection acts for
 *   /consent          approve or deny the app that is asking
 *
 * They are plain HTML on purpose: no framework, no build step. Each response
 * carries a strict Content-Security-Policy with a per-response nonce, so only
 * the one inline script we wrote can run, and nothing is loaded from elsewhere.
 */

export function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

const STYLE = `
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: Canvas; color: CanvasText; }
  main { width: min(26rem, 92vw); padding: 1.5rem; border: 1px solid #8884; border-radius: 12px; }
  h1 { font-size: 1.25rem; margin: 0 0 .25rem; }
  p.hint { margin: 0 0 1rem; opacity: .75; font-size: .9rem; }
  label { display: block; font-size: .85rem; margin: .75rem 0 .25rem; }
  input { width: 100%; box-sizing: border-box; padding: .55rem; font: inherit; border: 1px solid #8886; border-radius: 6px; }
  button { padding: .6rem 1rem; font: inherit; border-radius: 6px; border: 1px solid #8886; cursor: pointer; margin-top: 1rem; }
  button.primary { background: #1f6feb; color: #fff; border-color: #1f6feb; }
  button.link { border: 0; background: none; text-decoration: underline; padding: 0; margin-top: .75rem; }
  .row { display: flex; gap: .5rem; flex-wrap: wrap; }
  #msg { color: #c62828; min-height: 1.2rem; margin-top: .75rem; font-size: .9rem; }
  ul { padding-left: 1.1rem; } code { word-break: break-all; }
`;

function shell(title: string, body: string, script: string, nonce: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${STYLE}</style></head><body><main>${body}</main>
<script nonce="${nonce}">${script}</script></body></html>`;
}

export function htmlResponse(html: string, nonce: string): Response {
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
    },
  });
}

export const newNonce = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));

// Shared by the pages' scripts: POST JSON to our own auth API and follow the redirect it returns.
const CLIENT_HELPERS = `
  // Only a query signed by the OAuth server (it has a sig) is passed on; a plain ?next=/path is not an OAuth query.
  const oauthQuery = new URLSearchParams(location.search).has('sig') ? location.search.slice(1) : '';
  const msg = (t) => { document.getElementById('msg').textContent = t; };
  async function post(path, body) {
    const res = await fetch('/api/auth' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify(oauthQuery ? { ...body, oauth_query: oauthQuery } : body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || ('Request failed (' + res.status + ')'));
    return data;
  }
  function go(data) { if (data && data.url) { location.href = data.url; return true; } return false; }
`;

export function signInPage(nonce: string): string {
  const body = `
<h1>Sign in to Stockroom</h1>
<p class="hint">Sign in to connect your notes to your AI app.</p>
<form id="f">
  <div id="nameRow" hidden><label for="name">Your name</label><input id="name" autocomplete="name" maxlength="80"></div>
  <label for="email">Email</label><input id="email" type="email" required autocomplete="email">
  <label for="password">Password (at least 10 characters)</label><input id="password" type="password" required minlength="10" autocomplete="current-password">
  <div class="row"><button class="primary" id="go" type="submit">Sign in</button></div>
</form>
<button class="link" id="toggle" type="button">I need to create an account</button>
<div id="msg" role="alert"></div>`;
  const script = `${CLIENT_HELPERS}
  let signingUp = false;
  const $ = (id) => document.getElementById(id);
  $('toggle').onclick = () => {
    signingUp = !signingUp;
    $('nameRow').hidden = !signingUp;
    $('go').textContent = signingUp ? 'Create account' : 'Sign in';
    $('toggle').textContent = signingUp ? 'I already have an account' : 'I need to create an account';
    $('password').autocomplete = signingUp ? 'new-password' : 'current-password';
  };
  $('f').onsubmit = async (e) => {
    e.preventDefault(); msg('');
    const email = $('email').value, password = $('password').value;
    try {
      if (signingUp) await post('/sign-up/email', { name: $('name').value || email.split('@')[0], email, password });
      const data = await post('/sign-in/email', { email, password });
      if (!go(data)) {
        // A plain sign-in (not part of connecting an AI app) may carry ?next=/some/path on this same site.
        const next = new URLSearchParams(location.search).get('next');
        if (next && next.startsWith('/') && !next.startsWith('//') && !next.includes(String.fromCharCode(92))) location.href = next;
        else msg('Signed in. You can close this tab and go back to your AI app.');
      }
    } catch (err) { msg(err.message); }
  };`;
  return shell("Sign in", body, script, nonce);
}

export function selectCompanyPage(nonce: string, companies: { id: string; name: string }[]): string {
  const items = companies
    .map((c) => `<li><button type="button" class="primary pick" data-id="${esc(c.id)}">${esc(c.name)}</button></li>`)
    .join("");
  const body = `
<h1>Which company is this for?</h1>
<p class="hint">This connection will only see notes and members for the company you pick. To use another company, connect again.</p>
<ul style="list-style:none;padding:0">${items}</ul><div id="msg" role="alert"></div>`;
  const script = `${CLIENT_HELPERS}
  document.querySelectorAll('.pick').forEach((b) => b.onclick = async () => {
    msg('');
    try {
      await post('/organization/set-active', { organizationId: b.dataset.id });
      const data = await post('/oauth2/continue', { postLogin: true });
      go(data);
    } catch (err) { msg(err.message); }
  });`;
  return shell("Choose a company", body, script, nonce);
}

export function consentPage(
  nonce: string,
  info: { clientName: string; clientId: string; redirectHost: string; scopes: string[]; company: string; email: string },
): string {
  const scopes = info.scopes.map((s) => `<li><code>${esc(s)}</code></li>`).join("");
  const body = `
<h1>Allow ${esc(info.clientName)} to use Stockroom?</h1>
<p class="hint">Signed in as ${esc(info.email)}, acting for <strong>${esc(info.company)}</strong>.</p>
<p>The app says it is <strong>${esc(info.clientName)}</strong>. It identifies itself as <code>${esc(info.clientId)}</code> and will send you back to <code>${esc(info.redirectHost)}</code>. This is what the app says about itself, not something we verified.</p>
<p>It asks for:</p><ul>${scopes}</ul>
<div class="row"><button class="primary" id="allow" type="button">Allow</button><button id="deny" type="button">Deny</button></div>
<div id="msg" role="alert"></div>`;
  const script = `${CLIENT_HELPERS}
  const decide = (accept) => async () => {
    msg('');
    try { const data = await post('/oauth2/consent', { accept }); if (!go(data)) msg('Done.'); }
    catch (err) { msg(err.message); }
  };
  document.getElementById('allow').onclick = decide(true);
  document.getElementById('deny').onclick = decide(false);`;
  return shell("Allow access", body, script, nonce);
}

export function acceptInvitationPage(
  nonce: string,
  info: { email: string; emailVerified: boolean; invitations: { id: string; company: string; role: string }[] },
): string {
  const items = info.invitations
    .map(
      (i) =>
        `<li style="margin:.5rem 0"><strong>${esc(i.company)}</strong> as ${esc(i.role)} <button type="button" class="primary pick" data-id="${esc(i.id)}">Accept</button></li>`,
    )
    .join("");
  const body = `
<h1>Join a company</h1>
<p class="hint">Signed in as ${esc(info.email)}. Only invitations sent to this exact address are shown.</p>
${info.invitations.length ? `<ul style="list-style:none;padding:0">${items}</ul>` : "<p>There are no open invitations for this address. Ask a company admin to invite you, then reload this page.</p>"}
<div id="msg" role="alert"></div>`;
  const script = `
  const msg = (t) => { document.getElementById('msg').textContent = t; };
  document.querySelectorAll('.pick').forEach((b) => b.onclick = async () => {
    msg('');
    try {
      const res = await fetch('/accept-invitation', {
        method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ invitationId: b.dataset.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || ('Request failed (' + res.status + ')'));
      b.parentElement.textContent = 'You joined ' + data.company + ' as ' + data.role + '. To work in it, disconnect and reconnect the connector in your AI app and pick it.';
    } catch (err) { msg(err.message); }
  });`;
  return shell("Join a company", body, script, nonce);
}

/** Where Stripe Checkout sends the browser back to. It changes nothing: the plan changes only when Stripe's webhook arrives. */
export function billingReturnPage(nonce: string, success: boolean): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Stockroom billing</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem}</style></head><body>
<h1>${success ? "Thank you" : "Checkout cancelled"}</h1>
<p>${success ? "Your payment was sent to Stripe (test mode). Your plan changes as soon as Stripe confirms it, usually within a few seconds." : "Nothing was charged and your plan did not change."}</p>
<p>Go back to your chat and ask for <strong>my plan</strong> to check it. You can close this tab.</p>
<script nonce="${nonce}">/* no script needed; the nonce keeps the page policy identical to the others */</script></body></html>`;
}
