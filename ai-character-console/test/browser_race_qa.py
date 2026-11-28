"""Delayed responses remain owned by their original role, route, mode and request."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import urllib.request
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
data = tempfile.mkdtemp(prefix='cohabit-race-')
script = """import {createApp} from './server.mjs';
const app=createApp({dataDir:process.env.QA_DATA,password:'race-test-only-password',startMonitor:false,dsh:{state:async()=>({status:'offline',source:'unavailable'})},generate:async(c,key,system,messages)=>{await new Promise(r=>setTimeout(r,700));return{text:'reply-'+c.id+'-'+messages.at(-1).text}}});
app.server.listen(6389,'127.0.0.1');process.on('SIGTERM',async()=>{await app.close();process.exit(0)});"""
proc = subprocess.Popen(['node', '--input-type=module', '-e', script], cwd=root,
                        env={**os.environ, 'QA_DATA': data}, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
try:
    for _ in range(50):
        try:
            urllib.request.urlopen('http://127.0.0.1:6389/api/health', timeout=1)
            break
        except Exception:
            time.sleep(.1)
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://127.0.0.1:6389/#character/gemini/conversations')
        page.get_by_label('管理密码', exact=True).fill('race-test-only-password')
        page.get_by_role('button', name='进入工作台').click()
        expect(page.get_by_label('对话模式')).to_be_visible()

        def sandbox():
            page.get_by_label('对话模式').select_option('sandbox')
            expect(page.locator('#chat-note')).to_contain_text('独立的后台试聊')

        def send(text):
            page.get_by_label('试聊消息').fill(text)
            page.get_by_role('button', name='发送', exact=True).click()

        # Slow Gemini POST completes while a different role is showing live logs.
        sandbox()
        with page.expect_response(lambda r: r.request.method == 'POST' and r.url.endswith('/gemini/sandbox')):
            send('role-switch')
            page.evaluate("location.hash='#character/grok/conversations'")
            expect(page.locator('h1')).to_contain_text('Grok')
        page.wait_for_timeout(100)
        expect(page.locator('#messages')).not_to_contain_text('role-switch')
        expect(page.get_by_label('对话模式')).to_have_value('logs')

        # The same role switches back to live logs while its POST is pending.
        sandbox()
        with page.expect_response(lambda r: r.request.method == 'POST' and r.url.endswith('/grok/sandbox')):
            send('mode-switch')
            page.get_by_label('对话模式').select_option('logs')
        page.wait_for_timeout(100)
        expect(page.locator('#messages')).not_to_contain_text('mode-switch')

        # A delayed initial history GET must not overwrite live logs.
        held = []
        pattern = '**/api/characters/grok/sandbox?session=default'
        page.route(pattern, lambda route: held.append(route))
        page.get_by_label('对话模式').select_option('sandbox')
        page.wait_for_timeout(100)
        assert len(held) == 1
        page.get_by_label('对话模式').select_option('logs')
        held.pop().fulfill(status=200, content_type='application/json', body=json.dumps({'messages': [{'role': 'assistant', 'text': 'stale-mode-history'}]}))
        page.wait_for_timeout(100)
        expect(page.locator('#messages')).not_to_contain_text('stale-mode-history')
        page.unroute(pattern)

        # A delayed initial GET in the SAME mode must not replace a newer send.
        held = []
        count = [0]
        def delay_first(route):
            count[0] += 1
            if count[0] == 1:
                held.append(route)
            else:
                route.continue_()
        page.route(pattern, delay_first)
        page.get_by_label('对话模式').select_option('sandbox')
        page.wait_for_timeout(100)
        assert len(held) == 1
        send('newer-message')
        expect(page.locator('#messages')).to_contain_text('reply-grok-newer-message')
        held.pop().fulfill(status=200, content_type='application/json', body=json.dumps({'messages': [{'role': 'assistant', 'text': 'stale-initial-history'}]}))
        page.wait_for_timeout(100)
        expect(page.locator('#messages')).to_contain_text('reply-grok-newer-message')
        expect(page.locator('#messages')).not_to_contain_text('stale-initial-history')
        assert errors == [], errors
        print(json.dumps({'passed': True, 'checks': ['role switch during POST', 'mode switch during POST', 'mode switch during history GET', 'older history GET after newer send'], 'pageErrors': errors}))
        browser.close()
finally:
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
    shutil.rmtree(data, ignore_errors=True)
