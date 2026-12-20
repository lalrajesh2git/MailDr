'use strict';
const layout = document.querySelector('.signin-layout');
function fitSignIn() {
  layout.classList.remove('signin-compact','signin-extra-compact');
  if (layout.getBoundingClientRect().bottom <= window.innerHeight) return;
  layout.classList.add('signin-compact');
  if (layout.getBoundingClientRect().bottom > window.innerHeight)
    layout.classList.add('signin-extra-compact');
}
window.addEventListener('resize',fitSignIn);
window.addEventListener('load',fitSignIn);
fitSignIn();
document.getElementById('login').addEventListener('submit', async event => {
  event.preventDefault();
  const error = document.getElementById('error');
  error.textContent = '';
  try {
    const response = await fetch('/api/session', {method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({email:document.getElementById('email').value,password:document.getElementById('password').value})});
    if (!response.ok) throw Error((await response.json()).error);
    const next = new URLSearchParams(location.search).get('next') || '/';
    location.replace(/^\/(\?draft=[a-f0-9]{32})?$/.test(next) ? next : '/');
  } catch (err) {
    error.textContent = err.message;
    fitSignIn();
  }
});

document.getElementById('start-trial').addEventListener('click', event => {
  event.preventDefault();
  showSignup(false);
});


function showPanel(panel,focus) {
  for (const name of ['signin','signup','recovery','password']) {
    document.getElementById(name+'-panel').hidden = name!==panel;
  }
  fitSignIn();
  document.getElementById(focus).focus();
}
function showSignup(show) {
  showPanel(show?'signup':'signin',show?'signup-email':'email');
}
document.getElementById('show-signup').addEventListener('click',()=>showSignup(true));
document.getElementById('signup-here').addEventListener('click',()=>showSignup(true));
document.getElementById('show-signin').addEventListener('click',()=>showSignup(false));
document.getElementById('signup').addEventListener('submit',async event=>{
  event.preventDefault();
  const status = document.getElementById('signup-status');
  const button = event.submitter;
  button.disabled = true;
  status.textContent = '';
  try {
    const response = await fetch('/api/signup',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({email:document.getElementById('signup-email').value})});
    if (!response.ok) throw Error((await response.json()).error);
    status.textContent = 'Request received. Check your inbox for an invitation if approved.';
    event.target.reset();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
    fitSignIn();
  }
});


document.getElementById('nav-signin').addEventListener('click', event => {
  event.preventDefault();
  showSignup(false);
});

const accountLink = new URLSearchParams(location.hash.slice(1));
let accountToken = accountLink.get('invite') || accountLink.get('reset');
if (accountToken) {
  history.replaceState(null,'',location.pathname+location.search);
  document.getElementById('password-title').textContent = accountLink.has('invite')?'Set your password':'Choose a new password';
  showPanel('password','new-password');
} else if (new URLSearchParams(location.search).get('signup')==='1') {
  showSignup(true);
}

document.getElementById('forgot-password').addEventListener('click',()=>{
  document.getElementById('recovery-email').value=document.getElementById('email').value;
  showPanel('recovery','recovery-email');
});
document.getElementById('back-from-recovery').addEventListener('click',()=>showSignup(false));
async function submitAccountForm(event,path,data,statusId,success) {
  const status=document.getElementById(statusId);
  event.submitter.disabled=true;
  status.textContent='';
  try {
    const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    if (!response.ok) throw Error((await response.json()).error);
    success(status);
  } catch (error) {
    status.textContent=error.message;
  } finally {
    event.submitter.disabled=false;
    fitSignIn();
  }
}
document.getElementById('recovery').addEventListener('submit',event=>{
  event.preventDefault();
  submitAccountForm(event,'/api/password-reset',{email:document.getElementById('recovery-email').value},
    'recovery-status',status=>{status.textContent='If the account is eligible, a reset link will arrive by email.';});
});
document.getElementById('set-password').addEventListener('submit',event=>{
  event.preventDefault();
  const password=document.getElementById('new-password').value;
  if (password!==document.getElementById('confirm-password').value) {
    document.getElementById('password-status').textContent='The passwords must match.';
    return;
  }
  submitAccountForm(event,'/api/account-link',{token:accountToken,password},'password-status',()=>{
    accountToken=null;
    event.target.reset();
    showSignup(false);
    document.getElementById('error').textContent='Password saved. Sign in to continue.';
  });
});


(() => {
  const layout = document.querySelector('.signin-layout');
  const desktop = matchMedia('(min-width: 621px)');
  let frame;

  function fitPreview() {
    layout.style.removeProperty('--preview-scale');
    if (!desktop.matches) return;

    const bounds = layout.getBoundingClientRect();
    const availableHeight = document.documentElement.clientHeight - bounds.top - 2;
    const scale = Math.max(0.8, Math.min(1, availableHeight / bounds.height));
    if (scale < 1) layout.style.setProperty('--preview-scale', scale);
  }

  function scheduleFit() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(fitPreview);
  }

  addEventListener('resize', scheduleFit);
  new MutationObserver(scheduleFit).observe(layout, {
    subtree: true,
    attributes: true,
    attributeFilter: ['hidden'],
    childList: true,
    characterData: true
  });
  document.fonts.ready.then(scheduleFit);
  scheduleFit();
})();
