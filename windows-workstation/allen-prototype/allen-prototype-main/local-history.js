const status = document.querySelector('#history-status');
const list = document.querySelector('#revisions');
const older = document.querySelector('#older');
let before = null;
const time = value => new Intl.DateTimeFormat('zh-CN',{
  timeZone:'Asia/Shanghai', dateStyle:'medium', timeStyle:'medium',
}).format(new Date(value));

async function request(client, extra) {
  const params = new URLSearchParams({client,...extra});
  const res = await fetch('./workstation/browser-history?' + params, {
    headers:{'X-Allen-Archive':'1'}, cache:'no-store', referrerPolicy:'no-referrer',
  });
  if (!res.ok) throw Error('暂时无法读取个人备份，请检查工作站连接。');
  return res;
}

async function show() {
  older.disabled = true;
  try {
    const client = localStorage.getItem('allen.workstation.backup-client');
    if (!client) { status.textContent = '此浏览器尚未建立个人备份。'; return; }
    const response = await request(client,before ? {before:String(before)} : {});
    const {revisions,current} = await response.json();
    for (const row of revisions) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '下载';
      button.addEventListener('click', async () => {
        try {
          const file = await request(client,{id:String(row.id)});
          const a = document.createElement('a');
          a.href = URL.createObjectURL(await file.blob());
          a.download = 'Allen-personal-' + row.savedAt.replace(/[:.]/g,'-') + '.json';
          a.click();
          setTimeout(()=>URL.revokeObjectURL(a.href),10000);
        } catch (error) { status.textContent = error.message; }
      });
      item.append(document.createTextNode(time(row.savedAt) + (row.id === current ? ' · 当前备份　' : '　')),button);
      list.append(item);
    }
    before = revisions.at(-1)?.id ?? null;
    older.hidden = revisions.length !== 25;
    status.textContent = list.children.length ? '已显示 ' + list.children.length + ' 个版本（北京时间）。' : '此浏览器尚无已保存版本。';
  } catch (error) { status.textContent = error.message; }
  finally { older.disabled = false; }
}
older.addEventListener('click',show);
void show();
