"""Real Responses HTTP adapter: errors stay out of successful sandbox history."""
import json, os, shutil, subprocess, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
data = tempfile.mkdtemp(prefix='responses-status-browser-')
script = """import http from 'node:http';import {once} from 'node:events';import {createApp} from './server.mjs';
const upstream=http.createServer(async(req,res)=>{let raw='';for await(const c of req)raw+=c;const input=JSON.parse(raw).input.at(-1).content;
const bad=input==='failed-input'?'failed':input==='incomplete-input'?'incomplete':null;
res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({object:'response',status:bad||'completed',...(bad==='failed'?{error:{message:'fixture explicit model failure'}}:bad==='incomplete'?{incomplete_details:{reason:'max_output_tokens'}}:{}),output:[{type:'message',status:bad?'incomplete':'completed',content:[{type:'output_text',text:bad?'MUST_NOT_BECOME_HISTORY':'正常回复-'+input}]}]}));});
upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
const app=createApp({dataDir:process.env.QA_DATA,password:'responses-fixture-password',startMonitor:false,dsh:{state:async()=>({status:'offline',source:'unavailable'})}});
app.store.update('grok',{config:{model:'fixture',baseUrl:'http://127.0.0.1:'+upstream.address().port+'/v1',protocol:'responses'}},1);
app.server.listen(0,'127.0.0.1',()=>console.log(app.server.address().port));process.on('SIGTERM',async()=>{await app.close();await new Promise(r=>upstream.close(r));process.exit(0)});"""
proc = subprocess.Popen(['node', '--input-type=module', '-e', script], cwd=root,
                        env={**os.environ, 'QA_DATA': data}, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
try:
    port = int(proc.stdout.readline().strip())
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(f'http://127.0.0.1:{port}/#character/grok/conversations')
        page.get_by_label('管理密码', exact=True).fill('responses-fixture-password')
        page.get_by_role('button', name='进入工作台').click()

        def sandbox():
            page.get_by_label('对话模式').select_option('sandbox')
            expect(page.locator('#chat-note')).to_contain_text('独立的后台试聊')

        def send(text, status):
            page.get_by_label('试聊消息').fill(text)
            with page.expect_response(lambda r: r.request.method == 'POST' and r.url.endswith('/grok/sandbox')) as out:
                page.get_by_role('button', name='发送', exact=True).click()
            assert out.value.status == status
            expect(page.get_by_role('button', name='发送', exact=True)).to_be_enabled()

        sandbox()
        send('first-success', 200)
        expect(page.locator('#messages')).to_contain_text('正常回复-first-success')
        for text, reason in [('failed-input', 'fixture explicit model failure'), ('incomplete-input', 'max_output_tokens')]:
            send(text, 502)
            expect(page.locator('#toasts')).to_contain_text(reason)
            expect(page.get_by_label('试聊消息')).to_have_value(text)
            expect(page.locator('#messages')).not_to_contain_text('MUST_NOT_BECOME_HISTORY')
            expect(page.locator('#messages')).not_to_contain_text(text)
            expect(page.locator('#messages')).to_contain_text('正常回复-first-success')
        send('retry-success', 200)
        expect(page.locator('#messages')).to_contain_text('正常回复-retry-success')
        page.reload()
        sandbox()
        expect(page.locator('#messages')).to_contain_text('正常回复-first-success')
        expect(page.locator('#messages')).to_contain_text('正常回复-retry-success')
        expect(page.locator('#messages')).not_to_contain_text('MUST_NOT_BECOME_HISTORY')
        expect(page.locator('#messages')).not_to_contain_text('failed-input')
        expect(page.locator('#messages')).not_to_contain_text('incomplete-input')
        assert errors == [], errors
        print(json.dumps({'passed': True, 'checks': ['completed reply shown', 'failed error shown without history', 'incomplete reason shown without history', 'retry after error succeeds', 'reload preserves only successful history'], 'pageErrors': errors}))
        browser.close()
finally:
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
    shutil.rmtree(data, ignore_errors=True)
