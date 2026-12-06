if (location.origin === 'http://127.0.0.1:8765' || (location.protocol === 'https:' && location.hostname.endsWith('.ts.net'))) {
  const key = 'allen.personal.v1';
  let previous;
  let pending = false;

  async function save() {
    if (pending) return;
    pending = true;
    try {
      const payload = localStorage.getItem(key);
      if (!payload || payload === previous) return;
      let client = localStorage.getItem('allen.workstation.backup-client');
      if (!client) {
        client = crypto.randomUUID();
        localStorage.setItem('allen.workstation.backup-client', client);
      }
      const response = await fetch('./workstation/browser-backup?client=' + encodeURIComponent(client), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload,
      });
      if (response.ok) previous = payload;
    } catch (error) {
      console.warn('本机备份暂不可用', error.message);
    } finally {
      pending = false;
    }
  }

  void save();
  setInterval(save, 15000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void save();
  });
}
