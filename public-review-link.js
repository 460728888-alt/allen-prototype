const symbolPattern=/^\d{6}\.(SS|SZ)$/;
const invalidId='公开提醒编号无效';

export function publicReviewLink(base,page,symbol,id){
 const url=new URL(base);
 url.searchParams.delete('stock');
 url.searchParams.delete('reminder');
 if(page==='dossier'){
  url.searchParams.set('stock',symbol);
  url.searchParams.set('reminder',id);
 }
 url.hash=page==='dossier'?'dossier':page==='validation'?'reminderEvidence':'buyReminders';
 return url;
}

export function readPublicReviewLink(url){
 if(url.hash==='#reminderEvidence')return {page:'validation'};
 if(url.hash==='#buyReminders')return {page:'home'};
 if(url.hash!=='#dossier'||!url.searchParams.has('reminder'))return null;
 const symbol=url.searchParams.get('stock'),id=url.searchParams.get('reminder');
 const day=id?.slice(10);
 const validDay=typeof day==='string' && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
  Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10)===day;
 if(url.searchParams.getAll('reminder').length===1 && url.searchParams.getAll('stock').length===1 &&
    symbolPattern.test(symbol) && validDay && id===symbol+'@'+day)return {page:'dossier',symbol,id};
 return {page:'dossier',symbol:null,id:invalidId};
}
