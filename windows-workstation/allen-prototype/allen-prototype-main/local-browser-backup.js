import './local-entry-alerts.js';

if (location.origin === 'http://127.0.0.1:8765' || (location.protocol === 'https:' && location.hostname.endsWith('.ts.net'))) {
  const key = 'allen.personal.v1';
  let previous;
  let pending = false;

  function showMessage(text) {
    let warning = document.querySelector('#workstation-backup-warning');
    if (!warning) {
      warning = document.createElement('div');
      warning.id = 'workstation-backup-warning';
      warning.setAttribute('role','status');
      warning.style.cssText = 'padding:12px;background:#7f1d1d;color:white;text-align:center';
      document.body.prepend(warning);
    }
    warning.textContent = text;
  }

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
      if (response.status === 202) {
        showMessage('此版本已保存到个人备份历史。工作站已有较新版本，可在「运行状态 → 个人备份历史」查看。');
      } else document.querySelector('#workstation-backup-warning')?.remove();
    } catch (error) {
      showMessage('本机自动备份暂时失败，请检查工作站连接。可在股票池页面手动导出个人备份。');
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
