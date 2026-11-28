import test from 'node:test';
import assert from 'node:assert/strict';
import {createRetrieval,textKey} from './retrieval.mjs';
const vector=n=>Array.from({length:512},(_,i)=>i===n?1:0);
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const items=[{id:'fact',text:'fixture memory',about:[]}];
function fixture({fetcher,ranker,cache}={}){
 const c={enabled:true,endpoint:'http://127.0.0.1:18379/embeddings',model:'old',timeoutMs:5000},calls=[],ranks=[];let saved;
 const options={config:()=>({ext:{'memory-retrieval':c}}),readCache:()=>cache||{},writeCache:value=>saved=structuredClone(value),rank:async input=>{ranks.push(input);return ranker?ranker(input):'[{"index":0,"score":0.95}]';},fetchImpl:async(url,options)=>{const input=JSON.parse(options.body).input;calls.push({url:String(url),input});const embeddings=fetcher?await fetcher(String(url),input):input.map(()=>vector(1));return {ok:true,json:async()=>({data:embeddings.map(embedding=>({embedding}))})};}};
 return {c,calls,ranks,options,retrieval:createRetrieval(options),get saved(){return saved;},switchToNew(){c.endpoint='http://127.0.0.1:18380/embeddings';c.model='new';}};
}
test('PA-02 old warm response cannot enter a new identity; fresh warm and restart use new document vectors',async()=>{
 const started=deferred(),release=deferred();
 const f=fixture({fetcher:async(url,input)=>{if(url.includes(':18379/')){started.resolve();await release.promise;return input.map(()=>vector(0));}return input.map(t=>vector(t==='fixture memory'?1:0));}});
 const warming=f.retrieval.warm(items);const rejected=assert.rejects(warming,/configuration changed/);await started.promise;
 f.switchToNew();assert.deepEqual(await f.retrieval.retrieve('new query',items,[]),[]);release.resolve();await rejected;assert.equal(f.saved,undefined);
 await f.retrieval.warm(items);assert.equal(f.saved.schema,3);assert.equal(f.saved.identity,f.c.endpoint+'|new');assert.deepEqual(f.saved.vectors[textKey(items[0].text)],vector(1));
 assert.deepEqual(await f.retrieval.retrieve('new query',items,[]),[]);
 const restarted=createRetrieval({...f.options,readCache:()=>f.saved});const count=f.calls.length;await restarted.warm(items);assert.equal(f.calls.length,count);assert.deepEqual(await restarted.retrieve('new query',items,[]),[]);
});
test('PA-02 warm detects a configuration change even without another call resetting the cache',async()=>{
 const started=deferred(),release=deferred();const f=fixture({fetcher:async(_url,input)=>{started.resolve();await release.promise;return input.map(()=>vector(1));}});
 const warming=f.retrieval.warm(items),rejected=assert.rejects(warming,/configuration changed/);await started.promise;f.switchToNew();release.resolve();await rejected;assert.equal(f.saved,undefined);
 await f.retrieval.warm(items);assert.equal(f.saved.identity,f.c.endpoint+'|new');
});
test('PA-02 partially collected old batches never commit when the second batch becomes stale',async()=>{
 const second=deferred(),release=deferred();let oldBatches=0;const all=Array.from({length:33},(_,i)=>({id:String(i),text:'document '+i}));
 const f=fixture({fetcher:async(url,input)=>{if(url.includes(':18379/')){if(++oldBatches===2){second.resolve();await release.promise;}return input.map(()=>vector(0));}return input.map(()=>vector(1));}});
 const warming=f.retrieval.warm(all),rejected=assert.rejects(warming,/configuration changed/);await second.promise;f.switchToNew();release.resolve();await rejected;assert.equal(f.saved,undefined);
 await f.retrieval.warm(all);assert.equal(Object.keys(f.saved.vectors).length,33);assert.ok(Object.values(f.saved.vectors).every(v=>v[1]===1&&v[0]===0));assert.deepEqual(f.calls.filter(c=>c.url.includes(':18379/')).map(c=>c.input.length),[32,1]);
});
test('PA-02 an old query embedding cannot score a newly rebuilt index or invoke ranking',async()=>{
 const started=deferred(),release=deferred();const f=fixture({fetcher:async(url,input)=>{if(input[0]==='old query'){started.resolve();await release.promise;}return input.map(()=>vector(url.includes(':18379/')?0:1));}});
 await f.retrieval.warm(items);const query=f.retrieval.retrieve('old query',items,[]),rejected=assert.rejects(query,/configuration changed/);await started.promise;f.switchToNew();await f.retrieval.warm(items);release.resolve();await rejected;assert.equal(f.ranks.length,0);
 assert.equal((await f.retrieval.retrieve('new query',items,[]))[0].it.id,'fact');assert.equal(f.ranks.length,1);
});
test('PA-02 late ranking is discarded after configuration changes and the next retrieval can rank',async()=>{
 const started=deferred(),release=deferred();let n=0;const f=fixture({ranker:async()=>{if(++n===1){started.resolve();await release.promise;}return '[{"index":0,"score":0.95}]';}});
 await f.retrieval.warm(items);const query=f.retrieval.retrieve('query',items,[]),rejected=assert.rejects(query,/configuration changed/);await started.promise;f.switchToNew();await f.retrieval.warm(items);release.resolve();await rejected;
 assert.equal((await f.retrieval.retrieve('query',items,[]))[0].it.id,'fact');assert.equal(n,2);
});
test('PA-02 a generation change from A to B and back to A still invalidates the old pending warm',async()=>{
 const started=deferred(),release=deferred();const f=fixture({fetcher:async(_url,input)=>{if(input[0]==='fixture memory'){started.resolve();await release.promise;}return input.map(()=>vector(1));}});
 const warming=f.retrieval.warm(items),rejected=assert.rejects(warming,/configuration changed/);await started.promise;const original={...f.c};f.switchToNew();await f.retrieval.retrieve('query',[],[]);Object.assign(f.c,original);await f.retrieval.retrieve('query',[],[]);release.resolve();await rejected;assert.equal(f.saved,undefined);
});
test('PA-02 disabling during warm discards the pending response and re-enabling permits fresh indexing',async()=>{
 const started=deferred(),release=deferred();const f=fixture({fetcher:async(_url,input)=>{started.resolve();await release.promise;return input.map(()=>vector(1));}});
 const warming=f.retrieval.warm(items),rejected=assert.rejects(warming,/configuration changed/);await started.promise;f.c.enabled=false;release.resolve();await rejected;assert.equal(f.saved,undefined);assert.equal(await f.retrieval.retrieve('query',items,[]),null);
 f.c.enabled=true;await f.retrieval.warm(items);assert.equal(f.saved.schema,3);
});
test('PA-02 legacy caches are rebuilt once; schema3 valid caches are reused without altering memories',async()=>{
 const legacy={identity:'http://127.0.0.1:18379/embeddings|old',vectors:{[textKey(items[0].text)]:vector(0)}};const original=structuredClone(items);const f=fixture({cache:legacy});
 assert.deepEqual(await f.retrieval.retrieve('query',items,[]),[]);await f.retrieval.warm(items);assert.equal(f.saved.schema,3);assert.deepEqual(f.saved.vectors[textKey(items[0].text)],vector(1));assert.deepEqual(items,original);
 const next=fixture({cache:f.saved});await next.retrieval.warm(items);assert.equal(next.calls.length,0);assert.equal((await next.retrieval.retrieve('query',items,[]))[0].it.id,'fact');
});
