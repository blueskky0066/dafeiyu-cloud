import test from 'node:test'
import assert from 'node:assert/strict'
import {createRetrieval,fuse,parseRanking,textKey} from './retrieval.mjs'
const vector=(n=0)=>Array.from({length:512},(_,i)=>i===n?1:0)
const m=(id,text)=>({id,text})
function fixture(rank=async()=> '[{"index":0,"score":0.95}]',over={}){
 const config={ext:{'memory-retrieval':{enabled:true,endpoint:'http://127.0.0.1:18379/embeddings',timeoutMs:300,...over}}}
 const seen=[];let saved
 const retrieval=createRetrieval({config:()=>config,readCache:()=>({}),writeCache:x=>saved=x,rank,fetchImpl:async(u,o)=>{const texts=JSON.parse(o.body).input;seen.push(texts);return {ok:true,json:async()=>({data:texts.map(()=>({embedding:vector()}))})}}})
 return {retrieval,seen,config,get saved(){return saved}}
}
test('semantic-only paraphrase enters ranking without lexical overlap; empty judgment stays empty',async()=>{
 const items=[m('a','小明下周要做毕业答辩')],f=fixture();await f.retrieval.warm(items)
 const hits=await f.retrieval.retrieve('明天上台有点慌',items,[])
 assert.equal(hits[0].it.id,'a');assert.ok(hits[0].why.includes('语义重排'))
 const no=fixture(async()=> '[]');await no.retrieval.warm(items);assert.deepEqual(await no.retrieval.retrieve('早上好',items,[]),[])
})
test('warm cache prunes obsolete text and endpoint changes invalidate old vectors',async()=>{
 const f=fixture();await f.retrieval.warm([m('a','旧事实')]);await f.retrieval.warm([m('a','新事实')]);assert.equal(f.saved.vectors[textKey('旧事实')],undefined)
 f.config.ext['memory-retrieval'].model='changed';assert.deepEqual(await f.retrieval.retrieve('query',[m('a','新事实')],[]),[])
})
test('rank parser rejects invented, duplicate and nonnumeric indexes and filters weak relevance',()=>{
 const c=[{it:m('a','事实'),why:[]}]
 for(const raw of ['[{"index":2,"score":1}]','[{"index":0,"score":2}]','[{"index":0,"score":1},{"index":0,"score":1}]','oops'])assert.throws(()=>parseRanking(raw,c))
 assert.deepEqual(parseRanking('[{"index":0,"score":0.2}]',c),[])
})
test('rank timeout is bounded and subsequent requests avoid accumulating unfinished LLM calls',async t=>{
 // A live host keeps the loop running while the unreferenced abort deadline elapses.
 const host = setInterval(() => {}, 1000); t.after(() => clearInterval(host))
 const f=fixture(()=>new Promise(()=>{})),items=[m('a','事实')];await f.retrieval.warm(items)
 await assert.rejects(f.retrieval.retrieve('查询',items,[]),/timeout/)
 await assert.rejects(f.retrieval.retrieve('查询',items,[]),/busy/)
})
test('fusion deduplicates lexical and semantic candidates',()=>{
 const a={it:m('a','a'),why:['关键词']},b={it:m('b','b'),why:['语义召回']}
 assert.equal(fuse([a],[b,a]).length,2);assert.equal(fuse([a],[b,a])[0].it.id,'a')
})
