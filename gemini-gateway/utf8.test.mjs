import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createGateway, runCli} from './server.mjs';
import {prepare, MODEL} from './protocol.mjs';

test('split UTF-8 bytes in HTTP requests preserve Chinese text and tool argument strings', async t => {
  let prepared;
  const server = createGateway({token:'test', runner:async p => {
    prepared = p;
    return {message:{role:'assistant',content:'好'},finish_reason:'stop',usage:{}};
  }});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const messages = [{role:'user',content:'中文😀'}, {role:'assistant',content:null,tool_calls:[{id:'call_1',type:'function',function:{name:'tool',arguments:'{"text":"中文"}'}}]}];
  const data = Buffer.from(JSON.stringify({model:MODEL,messages}));
  const split = data.indexOf(Buffer.from('中')) + 1;
  const status = await new Promise((resolve,reject) => {
    const req = http.request({hostname:'127.0.0.1',port:server.address().port,path:'/v1/chat/completions',method:'POST',headers:{authorization:'Bearer test','content-length':data.length}}, res => {
      res.resume();res.on('end',()=>resolve(res.statusCode));
    });
    req.on('error',reject);
    req.write(data.subarray(0,split));
    setTimeout(()=>req.end(data.subarray(split)),20);
  });
  assert.equal(status,200);
  const envelope = JSON.parse(prepared.text.split('外层对话JSON：\n')[1]);
  assert.deepEqual(envelope.messages,messages);
});

test('split UTF-8 bytes from CLI stdout preserve the model response', async t => {
  const dir = await mkdtemp(join(tmpdir(),'gemini-cli-test-'));
  const executable = join(dir,'fixture.mjs');
  await writeFile(executable, `#!${process.execPath}\nconst data=Buffer.from(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'中文😀'}})+'\\n');const split=data.indexOf(Buffer.from('中'))+1;process.stdout.write(data.subarray(0,split));setTimeout(()=>process.stdout.write(data.subarray(split)),20);\n`, {mode:0o700});
  const previous = {AGY_BIN:process.env.AGY_BIN,GEMINI_WORK_DIR:process.env.GEMINI_WORK_DIR};
  process.env.AGY_BIN = executable; process.env.GEMINI_WORK_DIR = dir;
  t.after(async () => {
    for (const [key,value] of Object.entries(previous)) if(value===undefined) delete process.env[key]; else process.env[key]=value;
    await rm(dir,{recursive:true,force:true});
  });
  const result = await runCli(prepare({model:MODEL,messages:[{role:'user',content:'hello'}]}));
  assert.equal(result.message.content,'中文😀');
});
