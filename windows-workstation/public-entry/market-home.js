const key = 'allen.public.workstation-origin.v1';
const entry = document.getElementById('market-home');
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
  if (offered) { details.open = true; input.value = offered; }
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
const oldRoute = ['view', 'stock', 'reminder'].some(k => new URLSearchParams(location.search).has(k))
  || ['#buyReminders', '#dossier', '#reminderEvidence'].includes(location.hash);
if (oldRoute) entry.hidden = true;
if (!oldRoute) {
  fetch('./data/status.json', {cache: 'no-cache'}).then(async reply => {
    if (!reply.ok) throw Error('Market status unavailable');
    const status = await reply.json();
    const coverage = status.coverage;
    document.getElementById('public-date').textContent = /^\d{4}-\d{2}-\d{2}$/.test(status.dataThrough) ? status.dataThrough : '待核验';
    document.getElementById('public-coverage').textContent = Number.isInteger(coverage?.usable) && Number.isInteger(coverage?.requested)
      ? coverage.usable + ' / ' + coverage.requested : '待核验';
  }).catch(() => { document.getElementById('public-date').textContent = '暂时无法读取'; });
}
