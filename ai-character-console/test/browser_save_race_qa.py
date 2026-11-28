"""Correct behavior: late save responses preserve the current editor draft.
Only loopback app, temporary SQLite and synthetic memory text are used.
Uses actual local memory saves; no production or model requests.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
data = tempfile.mkdtemp(prefix='modal-save-review-')
script = """import {createApp} from './server.mjs';
const app=createApp({dataDir:process.env.QA_DATA,password:'modal-review-password',startMonitor:false,napcat:{configured:false},dsh:{state:async()=>({status:'offline',source:'unavailable'})}});
app.server.listen(0,'127.0.0.1',()=>console.log(app.server.address().port));
process.on('SIGTERM',async()=>{await app.close();process.exit(0)});"""
proc = subprocess.Popen(['node', '--input-type=module', '-e', script], cwd=ROOT,
                        env={**os.environ, 'QA_DATA': data}, text=True,
                        stdout=subprocess.PIPE, stderr=subprocess.PIPE)
try:
    port = int(proc.stdout.readline())
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page()
        page_errors, console_errors = [], []
        page.on('pageerror', lambda e: page_errors.append(str(e)))
        page.on('console', lambda msg: console_errors.append(msg.text) if msg.type == 'error' else None)
        if os.environ.get('QA_APP_OVERRIDE'):
            page.route('**/app.js', lambda route: route.fulfill(content_type='application/javascript', body=Path(os.environ['QA_APP_OVERRIDE']).read_text()))
        page.goto(f'http://127.0.0.1:{port}/#character/gemini/memories')
        page.get_by_label('管理密码', exact=True).fill('modal-review-password')
        page.get_by_role('button', name='进入工作台').click()
        expect(page.locator('#memory-list')).to_have_count(1)
        held = []
        def delay(route):
            if route.request.method == 'POST':
                held.append((route, route.fetch()))
            else:
                route.continue_()
        page.route('**/api/characters/*/memories', delay)
        results = []
        for target, status in [('grok', 201), ('gemini', 201), ('grok', 502), ('gemini', 502)]:
            page.evaluate("location.hash='#character/gemini/memories'")
            expect(page.locator('h1')).to_contain_text('Gemini')
            expect(page.locator('#memory-list')).to_have_count(1)
            page.get_by_role('button', name='添加记忆', exact=True).click()
            page.get_by_label('值得记住的事').fill('GEMINI_SAVED_' + target)
            page.get_by_role('button', name='保存记忆', exact=True).click()
            for _ in range(100):
                if held:
                    break
                page.wait_for_timeout(20)
            assert len(held) == 1
            page.keyboard.press('Escape')
            if target == 'grok':
                page.evaluate("location.hash='#character/grok/memories'")
                expect(page.locator('h1')).to_contain_text('Grok')
                expect(page.locator('#memory-list')).to_have_count(1)
            page.get_by_role('button', name='添加记忆', exact=True).click()
            page.get_by_label('值得记住的事').fill('CURRENT_UNSAVED_DRAFT_' + target)
            expect(page.locator('#modal')).to_be_visible()
            route, response = held.pop()
            assert response.status == 201
            if status == 201:
                route.fulfill(response=response)
            else:
                route.fulfill(status=502, content_type='application/json', body=json.dumps({'error':'LATE_SAVE_ERROR'}))
            page.wait_for_timeout(150)
            expect(page.locator('#modal')).to_be_visible()
            expect(page.get_by_label('值得记住的事')).to_have_value('CURRENT_UNSAVED_DRAFT_' + target)
            expect(page.locator('#toasts')).not_to_contain_text('记忆已保存')
            expect(page.locator('#toasts')).not_to_contain_text('LATE_SAVE_ERROR')
            page.unroute('**/api/characters/*/memories', delay)
            page.get_by_role('button', name='保存记忆', exact=True).click()
            expect(page.locator('#modal')).not_to_be_visible()
            expect(page.locator('#memory-list')).to_contain_text('CURRENT_UNSAVED_DRAFT_' + target)
            results.append(f'{target} replacement modal, late {status} preserves draft and current save succeeds')
            page.route('**/api/characters/*/memories', delay)
            page.evaluate("document.querySelector('#toasts').replaceChildren()")
        # A current failure must remain visible; stale suppression is scoped.
        page.unroute('**/api/characters/*/memories', delay)
        def reject_current(route):
            if route.request.method == 'POST':
                route.fulfill(status=502, content_type='application/json', body=json.dumps({'error':'CURRENT_SAVE_ERROR'}))
            else:
                route.continue_()
        page.route('**/api/characters/*/memories', reject_current)
        page.get_by_role('button', name='添加记忆', exact=True).click()
        page.get_by_label('值得记住的事').fill('CURRENT_ERROR_DRAFT')
        page.get_by_role('button', name='保存记忆', exact=True).click()
        expect(page.locator('#toasts')).to_contain_text('CURRENT_SAVE_ERROR')
        expect(page.locator('#modal')).to_be_visible()
        expect(page.get_by_label('值得记住的事')).to_have_value('CURRENT_ERROR_DRAFT')
        results.append('current save error remains visible and preserves draft')
        assert not page_errors, page_errors
        assert all('Failed to load resource' in e and '502' in e for e in console_errors), console_errors
        print(json.dumps({'passed': True, 'checks': results,
                          'page_errors': page_errors, 'expected_injected_502_console_errors': console_errors, 'real_model_calls': 0,
                          'production_connections': False}, ensure_ascii=False))
        browser.close()
finally:
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
    shutil.rmtree(data, ignore_errors=True)
