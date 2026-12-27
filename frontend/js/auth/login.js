/** Login / first account controller. Does not load protected application data. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const form = $('loginForm'), submit = $('loginSubmit'), retry = $('loginRetry');
  const username = $('username'), password = $('password'), confirmation = $('confirmPassword');
  const state = { ready:false, setup:false, tokenRequired:false, busy:false, checking:false,
    disposed:false, retryMode:'status', expectedUsername:'', uncertainSetup:false, blockedUntil:0 };
  const requests = new Set();
  let countdown = null, statusSerial = 0, version = '', initialFocus=true;
  const normalize = value => value.trim().toLowerCase();

  function destination() {
    const params = new URLSearchParams(window.location.search);
    if (params.has('phone')) return '/phone.html';
    return '/app.html';
  }
  function error(message) {
    if (state.disposed) return;
    $('loginError').textContent = message;
    $('loginError').style.display = message ? 'block' : 'none';
  }
  function status(message) { if (!state.disposed) $('loginStatus').textContent = message; }
  function controls() {
    if (state.disposed) return;
    const seconds = Math.max(0, Math.ceil((state.blockedUntil-Date.now())/1000));
    submit.disabled = !state.ready || state.busy || state.checking || seconds>0;
    submit.textContent = state.busy ? 'Signing in…' : state.checking ? 'Checking…' : seconds ? `Try again in ${seconds}s` : state.setup ? 'Create admin account' : 'Sign in';
    form.setAttribute('aria-busy', String(state.busy || state.checking));
    form.querySelectorAll('input').forEach(input => { input.disabled=state.busy || state.checking; });
    retry.disabled = state.busy || state.checking;
    if (!seconds && countdown) { clearInterval(countdown); countdown=null; }
  }
  function retryButton(mode, text) {
    state.retryMode=mode; retry.textContent=text; retry.hidden=false;
  }
  async function request(path, options={}) {
    const controller = new AbortController(); requests.add(controller);
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(path, { credentials:'same-origin', cache:'no-store', ...options, signal:controller.signal });
      let data;
      try { data=await response.json(); } catch { throw new Error('The server returned an unreadable response.'); }
      if (!data || typeof data!=='object' || Array.isArray(data)) throw new Error('The server returned an unreadable response.');
      if (!response.ok || data.ok===false) {
        const err = new Error(typeof data.error==='string' ? data.error : 'Could not complete sign-in.');
        err.status=response.status;
        const header=response.headers?.get?.('Retry-After');
        err.retryAfter=Number.isFinite(Number(header))&&Number(header)>0 ? Number(header) : Math.ceil((Date.parse(header)-Date.now())/1000);
        throw err;
      }
      return data;
    } finally { clearTimeout(timer); requests.delete(controller); }
  }
  function mode(data) {
    if (typeof data.setupRequired!=='boolean' || typeof data.bootstrapTokenRequired!=='boolean') throw new Error('Could not read account setup status.');
    state.setup=data.setupRequired; state.tokenRequired=state.setup && data.bootstrapTokenRequired;
    $('loginTitle').textContent=state.setup ? 'Create administrator' : 'Sign in';
    $('displayNameField').hidden=!state.setup;
    $('bootstrapTokenField').hidden=!state.tokenRequired;
    $('localSetupHint').hidden=!(state.tokenRequired && data.localSetupFile === true);
    $('bootstrapToken').required=state.tokenRequired;
    $('confirmPasswordField').hidden=!state.setup;
    confirmation.required=state.setup;
    password.autocomplete=state.setup ? 'new-password' : 'current-password';
    password.minLength=state.setup ? 8 : 1;
    if (state.setup) username.maxLength=80;
    else { username.removeAttribute('maxlength'); confirmation.value=''; $('bootstrapToken').value=''; }
    state.ready=true;
  }
  async function csrf(fresh=false) {
    if (fresh) window.IGSApi?.clearCsrfToken?.();
    if (!window.IGSApi?.ensureCsrfToken) throw new Error('Secure session support is unavailable. Reload this page.');
    const controller=new AbortController();requests.add(controller);
    const timer=setTimeout(()=>controller.abort(),10000);
    try{await window.IGSApi.ensureCsrfToken({signal:controller.signal});}
    finally{clearTimeout(timer);requests.delete(controller);}
  }
  async function boot() {
    if (state.checking || state.disposed) return;
    const serial=++statusSerial;
    state.checking=true; state.ready=false; retry.hidden=true;
    status('Checking account setup…'); controls();
    try {
      const [data] = await Promise.all([request('/api/auth/setup-status'), csrf(true)]);
      if (state.disposed || serial!==statusSerial) return;
      mode(data); status('');
    } catch {
      if (state.disposed || serial!==statusSerial) return;
      error('Could not check the app server. Retry the connection before signing in.');
      retryButton('status','Retry connection'); status('');
    } finally { if (!state.disposed && serial===statusSerial) { state.checking=false; controls();if(state.ready&&initialFocus){username.focus();initialFocus=false;} } }
  }
  async function sessionMatches(expected) {
    const data=await request('/api/auth/me');
    return data.authenticated===true && typeof data.user?.username==='string' && normalize(data.user.username)===expected;
  }
  function enter() {
    if (state.disposed) return;
    password.value=''; confirmation.value=''; $('bootstrapToken').value='';
    window.location.assign(destination());
  }
  async function reconcile(expected, wasSetup) {
    status('Checking whether sign-in completed…');
    state.expectedUsername=expected; state.uncertainSetup=wasSetup;
    try {
      if (await sessionMatches(expected)) { enter(); return true; }
      if (state.disposed) return false;
      if (wasSetup) mode(await request('/api/auth/setup-status'));
      if (state.disposed) return false;
      error(wasSetup && !state.setup
        ? 'Setup may have completed. Sign in using the credentials you entered.'
        : 'Sign-in could not be confirmed. Your entries are still here; try again.');
      status(''); retry.hidden=true;
    } catch {
      if (!state.disposed) {
        error('Could not confirm sign-in. Check the connection before trying again.');
        retryButton('session','Check sign-in'); status('');
      }
    }
    return false;
  }
  async function send(body, setup) {
    const options={ method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) };
    const path=setup ? '/api/auth/setup' : '/api/auth/login';
    try { return await request(path,options); }
    catch (err) {
      // This exact rejection happens before credential work; one fresh-token retry is safe.
      if (err.status!==403 || err.message!=='Invalid CSRF token') throw err;
      await csrf(true);
      if (state.disposed) throw new Error('Page closed');
      return request(path,options);
    }
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!state.ready || state.busy || state.checking || state.disposed || state.blockedUntil>Date.now()) return;
    const body={ username:username.value.trim(), password:password.value }, setup=state.setup;
    if (!body.username || !body.password) { error('Enter your username and password.'); return; }
    if (setup) {
      if (body.username.length>80 || /[\x00-\x1F\x7F]/.test(body.username)) { error('Use a username of at most 80 characters without control characters.'); return; }
      if (body.password.length<8) { error('Use at least 8 characters for the administrator password.'); return; }
      if (new TextEncoder().encode(body.password).length>72) { error('Password is too long. Use a shorter password (at most 72 UTF-8 bytes).'); return; }
      if (body.password!==confirmation.value) { error('Passwords do not match.'); confirmation.focus(); return; }
      body.displayName=$('displayName').value.trim();
      if (state.tokenRequired) {
        body.bootstrapToken=$('bootstrapToken').value;
        if (!body.bootstrapToken) { error('Enter the setup token.'); return; }
      }
    }
    state.busy=true; retry.hidden=true; error(''); controls();
    try {
      await send(body,setup);
      if (state.disposed) return;
      await reconcile(normalize(body.username),setup);
    } catch (err) {
      if (state.disposed) return;
      if (err.status===429) {
        const seconds=Math.max(1,Math.min(3600,Number.isFinite(err.retryAfter)?err.retryAfter:5));
        state.blockedUntil=Date.now()+seconds*1000;
        error('Too many sign-in attempts. Wait before trying again.');
        if (!countdown) countdown=setInterval(controls,1000);
      } else if (setup && err.status===409) {
        try { mode(await request('/api/auth/setup-status')); }
        catch { state.ready=false; retryButton('status','Retry connection'); }
        error('Initial setup is already complete. Sign in with an existing administrator account.');
      } else if (!err.status || err.status>=500) {
        await reconcile(normalize(body.username),setup);
      } else error(err.message);
    } finally { if (!state.disposed) { state.busy=false; controls(); } }
  });
  retry.addEventListener('click', async () => {
    if (state.busy || state.checking || state.disposed) return;
    error('');
    if (state.retryMode==='status') return boot();
    state.checking=true; controls(); retry.hidden=true;
    try { await reconcile(state.expectedUsername,state.uncertainSetup); }
    finally { if (!state.disposed) { state.checking=false; controls(); } }
  });
  function footer() {
    if (state.disposed) return;
    const brand=window.IGSBranding?.get?.().displayName || 'IGS Inventory';
    $('loginVersion').textContent=version ? `${brand} - Version ${version}` : brand;
  }
  window.addEventListener('igs-branding-change',footer);
  request('/api/health').then(data=>{ if(typeof data.app_version==='string')version=data.app_version.slice(0,40);footer(); }).catch(footer);
  window.IGSBranding?.ready?.then?.(footer,footer);
  const reason=new URLSearchParams(window.location.search).get('reason');
  if (reason==='idle' || reason==='expired') error('You were signed out after a period of inactivity.');
  window.addEventListener('pagehide',()=>{
    state.disposed=true; statusSerial++; clearInterval(countdown); countdown=null;
    for (const controller of requests) controller.abort();
    window.removeEventListener('igs-branding-change',footer);
  });
  window.addEventListener('pageshow',event=>{ if(event.persisted)window.location.reload(); });
  boot();
})();
