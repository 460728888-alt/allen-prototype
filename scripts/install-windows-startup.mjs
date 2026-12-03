import fs from 'node:fs';
import path from 'node:path';
import {PROJECT_DIRECTORY} from '../local-paths.js';

if (process.platform !== 'win32' || !process.env.APPDATA) throw Error('此脚本只在 Windows 上使用。');
const folder = path.join(process.env.APPDATA, 'Microsoft','Windows','Start Menu','Programs','Startup');
const file = path.join(folder, 'AllenStockWorkstation.cmd');
const marker = 'REM Managed by AllenStockWorkstation';
const previous = fs.existsSync(file) ? fs.readFileSync(file,'utf8') : null;
if (previous && !previous.includes(marker)) throw Error('同名启动项不是本程序创建的，已保留。');
if (process.argv.includes('--remove')) {
  if (previous) fs.unlinkSync(file);
  console.log('已移除本程序的登录启动项，数据和代码均保留。');
} else {
  // cmd expands percent signs even inside quotes. Reject unsafe paths instead of
  // constructing a command that might execute differently from the displayed path.
  if (/[\r\n"%!]/.test(PROJECT_DIRECTORY + process.execPath)) throw Error('请把项目放到不含 %, ! 或引号的目录再安装启动项。');
  fs.mkdirSync(folder,{recursive:true});
  const content = '@echo off\r\nchcp 65001 >nul\r\n' + marker + '\r\ncd /d "' + PROJECT_DIRECTORY + '"\r\n"' + process.execPath + '" --env-file-if-exists=.env.local scripts/local-supervisor.mjs\r\n';
  fs.writeFileSync(file, content, 'utf8');
  console.log('已添加当前用户登录后的启动项。电脑登录 Windows 后网站和本地调度会运行。');
  console.log('移除方式：node scripts/install-windows-startup.mjs --remove');
}
