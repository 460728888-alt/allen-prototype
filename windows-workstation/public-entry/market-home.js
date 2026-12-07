const key = 'allen.public.workstation-origin.v1';
const details = document.getElementById('connect-desk');
const open = document.getElementById('open-desk');
const input = document.getElementById('desk-address');
function originFor(value) {
  try {
    const u = new URL(value);
    if (u.protocol === 'https:' && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net$/.test(u.hostname) &&
      !u.username && !u.password && !u.port && u.pathname === '/' && !u.search && !u.hash) return u.origin;
  } catch {}
  return null;
}
let saved;
try { saved = originFor(localStorage.getItem(key)); } catch {}
if (saved) {
  input.value = saved;
  open.href = saved + '/#sim-account';
}
const candidate = new URLSearchParams(location.hash.slice(1)).get('connect');
if (candidate) {
  history.replaceState(null, '', location.pathname + location.search);
  const offered = originFor(candidate);
  if (offered) { details.open = true; input.value = offered; requestAnimationFrame(() => input.focus()); }
}
open.addEventListener('click', e => {
  if (saved) return;
  e.preventDefault();
  details.open = true;
  input.focus();
});
document.getElementById('connect-form').addEventListener('submit', e => {
  e.preventDefault();
  const address = originFor(input.value.trim());
  if (!address) {
    document.getElementById('connect-error').textContent = '请输入完整的 Tailscale HTTPS 根地址。';
    return;
  }
  try { localStorage.setItem(key, address); } catch {}
  location.assign(address + '/#sim-account');
});
