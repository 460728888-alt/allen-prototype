import test from 'node:test';
import assert from 'node:assert/strict';
import {publicReviewLink,readPublicReviewLink} from './public-review-link.js';

test('a public reminder and the rule verification survive nested Pages URLs',()=>{
 const base='https://owner.github.io/research/?language=zh#buyReminders',symbol='600809.SS',id=symbol+'@2026-12-02';
 const link=publicReviewLink(base,'dossier',symbol,id);
 assert.equal(link.pathname,'/research/');assert.equal(link.searchParams.get('language'),'zh');
 assert.deepEqual(readPublicReviewLink(link),{page:'dossier',symbol,id});
 const evidence=publicReviewLink(link,'validation');
 assert.deepEqual(readPublicReviewLink(evidence),{page:'validation'});assert.equal(evidence.searchParams.has('reminder'),false);
 assert.deepEqual(readPublicReviewLink(publicReviewLink(evidence,'home')),{page:'home'});
});

test('mismatched and invalid public ids never select an unrelated rolling dossier',()=>{
 const base='https://owner.github.io/research/';
 for(const invalid of ['600810.SS@2026-12-02','600809.SS@2026-02-31','undefined','']){
  assert.equal(readPublicReviewLink(publicReviewLink(base,'dossier','600809.SS',invalid)).symbol,null);
 }
 const dup=publicReviewLink(base,'dossier','600809.SS','600809.SS@2026-12-02');
 dup.searchParams.append('reminder','600809.SS@2026-12-01');assert.equal(readPublicReviewLink(dup).symbol,null);
 assert.equal(readPublicReviewLink(new URL('?stock=600809.SS#dossier',base)),null);
});
