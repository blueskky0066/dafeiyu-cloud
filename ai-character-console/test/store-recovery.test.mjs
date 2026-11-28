import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,unlinkSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../lib/store.mjs';

test('existing database requires its own key and keeps the bound account on restart',t=>{
 const dir=mkdtempSync(join(tmpdir(),'cohabit-key-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const path=join(dir,'encryption.key');
 let store=new Store(dir,{primaryQQ:'123456'});
 store.update('grok',{apiKey:'recovery-fixture'},1);
 store.db.exec('DROP INDEX messages_session'); // upgrade a database from the previous schema
 store.close();
 const key=readFileSync(path);
 unlinkSync(path);
 assert.throws(()=>new Store(dir),/encryption.key/);
 assert.equal(existsSync(path),false);
 writeFileSync(path,Buffer.alloc(32));
 assert.throws(()=>new Store(dir),/解密/);
 writeFileSync(path,key);
 store=new Store(dir,{primaryQQ:'654321'});
 assert.equal(store.get('dafeiyu').qqAccount,'123456');
 assert.equal(store.credential('grok'),'recovery-fixture');
 assert.ok(store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='messages_session'").get());
 store.message('grok','session-a','user','first');
 store.message('grok','session-b','user','other session');
 store.message('claude','session-a','user','other character');
 store.message('grok','session-a','assistant','second');
 assert.deepEqual(store.messages('grok','session-a').map(row=>row.text),['first','second']);
 const plan=store.db.prepare('EXPLAIN QUERY PLAN SELECT rowid FROM messages WHERE character_id=? AND session_id=? ORDER BY rowid DESC LIMIT 40').all('grok','session-a');
 assert.ok(plan.some(row=>/SEARCH messages USING (?:COVERING )?INDEX messages_session/.test(row.detail)));
 store.close();
});
