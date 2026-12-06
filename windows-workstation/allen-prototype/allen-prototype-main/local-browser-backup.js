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
      if (!response.ok) throw Error('Backup HTTP ' + response.status);
      previous = payload;
      document.querySelector('#workstation-backup-warning')?.remove();
    } catch (error) {
      let warning = document.querySelector('#workstation-backup-warning');
      if (!warning) {
        warning = document.createElement('div');
        warning.id = 'workstation-backup-warning';
        warning.setAttribute('role', 'alert');
        warning.style.cssText = 'padding:12px;background:#7f1d1d;color:white;text-align:center';
        warning.textContent = '\u672c\u673a\u81ea\u52a8\u5907\u4efd\u6682\u65f6\u5931\u8d25\uff0c\u8bf7\u68c0\u67e5\u7535\u8111\u548c\u7f51\u7edc\u8fde\u63a5\uff0c\u5e76\u5728\u80a1\u7968\u6c60\u9875\u9762\u624b\u52a8\u5bfc\u51fa\u5907\u4efd\u3002';
        document.body.prepend(warning);
      }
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
