import test from 'node:test';
import assert from 'node:assert/strict';
import {createOneBotClient} from './onebot-client.mjs';
class Socket{
 static all=[];
 constructor(){this.readyState=0;this.sent=[];Socket.all.push(this);}
 close(){this.readyState=3;}
 send(raw){this.sent.push(JSON.parse(raw));}
 open(){this.readyState=1;this.onopen?.();}
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){const end=Date.now()+400;while(!fn()){if(Date.now()>end)throw Error('condition timeout');await sleep(2);}}
function harness(t,options={}){const original=globalThis.WebSocket;globalThis.WebSocket=Socket;Socket.all=[];const events=[];const client=createOneBotClient({endpoint:()=>({httpUrl:'',wsUrl:'ws://localhost'}),onEvent:x=>events.push(x),onState(){},log:{warn(){},info(){}},connectTimeoutMs:50,reconnectMinMs:5,reconnectMaxMs:20,...options});t.after(()=>{client.stop();globalThis.WebSocket=original;});return {client,events};}
test('late events from old socket neither reject new requests nor create duplicate connections',async t=>{const {client,events}=harness(t);client.start();const old=Socket.all[0];old.open();client.restart();const current=Socket.all[1];current.open();const result=client.call('get_login_info');old.onclose({code:1005});old.onmessage({data:JSON.stringify({post_type:'message',message_id:'stale'})});const req=current.sent[0];current.onmessage({data:JSON.stringify({echo:req.echo,status:'ok',data:{user_id:1000000001}})});assert.equal((await result).user_id,1000000001);await sleep(20);assert.equal(Socket.all.length,2);assert.equal(client.state,'connected');assert.equal(events.length,0);});
test('handshake timeout retries instead of staying in connecting forever',async t=>{const {client}=harness(t,{connectTimeoutMs:15});client.start();await until(()=>Socket.all.length===2);Socket.all[1].open();assert.equal(client.state,'connected');});
test('error without close is retried; stopped client ignores old open event',async t=>{const {client}=harness(t);client.start();Socket.all[0].onerror();await until(()=>Socket.all.length===2);const last=Socket.all[1];client.stop();last.open();await sleep(20);assert.equal(client.state,'stopped');assert.equal(Socket.all.length,2);});

test('ambiguous HTTP write failures never replay a QQ action over WebSocket',async t=>{
 const {client}=harness(t,{endpoint:()=>({httpUrl:'http://unused.invalid',wsUrl:'ws://unused.invalid'})});
 client.start();const socket=Socket.all[0];socket.open();let writes=0;
 t.mock.method(globalThis,'fetch',async()=>{writes++;throw TypeError('connection reset after action committed');});
 for(const action of ['send_group_msg','send_private_msg','set_group_ban','delete_msg','unknown_extension_action']){
  await assert.rejects(client.call(action,{message:'test'}),/请求结果不确定，未自动重试/);
 }
 assert.equal(writes,5);assert.equal(socket.sent.length,0);
});

test('read-only HTTP failures still fall back and HTTP application errors do not retry',async t=>{
 const {client}=harness(t,{endpoint:()=>({httpUrl:'http://unused.invalid',wsUrl:'ws://unused.invalid'})});
 client.start();const socket=Socket.all[0];socket.open();
 t.mock.method(globalThis,'fetch',async()=>{throw TypeError('network unavailable');});
 const pending=client.call('get_group_root_files',{group_id:12345});
 await until(()=>socket.sent.length===1);const request=socket.sent[0];
 socket.onmessage({data:JSON.stringify({echo:request.echo,status:'ok',data:{files:[]}})});
 assert.deepEqual(await pending,{files:[]});
 globalThis.fetch=async()=>({json:async()=>({status:'failed',retcode:100,message:'denied'})});
 await assert.rejects(client.call('get_group_root_files'),/denied/);
 assert.equal(socket.sent.length,1);
});

test('HTTP envelope keeps protocol evidence while default calls stay compatible',async t=>{
 const {client}=harness(t,{endpoint:()=>({httpUrl:'http://unused.invalid'})});
 t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({status:'ok',retcode:0,data:{message_id:91}})}));
 assert.deepEqual(await client.call('send_private_msg'),{message_id:91});
 assert.deepEqual(await client.call('send_private_msg',{}, {responseEnvelope:true}),{onebotEnvelope:true,transport:'http',status:'ok',retcode:0,data:{message_id:91}});
});

test('conflicting and malformed HTTP statuses cannot become successful receipts',async t=>{
 const {client}=harness(t,{endpoint:()=>({httpUrl:'http://unused.invalid'})});
 for(const packet of [{status:'ok',retcode:100},{status:'failed',retcode:0},{},{status:'async',retcode:0},null]){
  t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>packet}));
  await assert.rejects(client.call('send_private_msg'),e=>['rejected','unknown'].includes(e.outcome));
 }
 t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>{throw Error('bad JSON');}}));
 await assert.rejects(client.call('send_private_msg'),e=>e.outcome==='unknown');
});

test('WebSocket envelopes, explicit rejection, timeout and disconnected states are distinct',async t=>{
 const {client}=harness(t);await assert.rejects(client.call('send_private_msg'),e=>e.outcome==='not_sent');
 client.start();const socket=Socket.all[0];socket.open();
 const ok=client.call('send_private_msg',{}, {responseEnvelope:true});
 socket.onmessage({data:JSON.stringify({echo:socket.sent.at(-1).echo,status:'ok',retcode:0,data:{message_id:92}})});
 assert.deepEqual(await ok,{onebotEnvelope:true,transport:'ws',status:'ok',retcode:0,data:{message_id:92}});
 const denied=client.call('send_private_msg');
 socket.onmessage({data:JSON.stringify({echo:socket.sent.at(-1).echo,status:'failed',retcode:100})});
 await assert.rejects(denied,e=>e.outcome==='rejected');
 await assert.rejects(client.call('send_private_msg',{}, {timeoutMs:5}),e=>e.outcome==='unknown');
 assert.equal(socket.sent.length,3);
});

test('WebSocket disconnect and synchronous send failure clean pending calls without replay',async t=>{
 const {client}=harness(t);client.start();const socket=Socket.all[0];socket.open();
 const pending=client.call('send_private_msg');client.stop();
 await assert.rejects(pending,e=>e.outcome==='unknown');
 client.start();const next=Socket.all.at(-1);next.open();next.send=()=>{throw Error('reset');};
 await assert.rejects(client.call('send_private_msg'),e=>e.outcome==='unknown');
 client.stop();
});
