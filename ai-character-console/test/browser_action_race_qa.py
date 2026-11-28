"""Connection and diagnostic responses stay with their role, page, request and nodes."""
import json,os,shutil,subprocess,tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
root=Path(__file__).resolve().parents[1];data=tempfile.mkdtemp(prefix='action-race-')
script="""import {createApp} from './server.mjs';
const binding=id=>({napcat:{configured:false},dsh:{state:async()=>({status:'online',source:'live',modules:[{id:'dafeiyu-social-understanding'},{id:'social-learning'}]}),diagnostics:async()=>({items:[{id:'trace-'+id,kind:'turn',chatId:'group:12345',createdAt:new Date().toISOString(),input:id+'-source',query:id+'-source',references:{revision:1,notes:[],images:[],sources:[]},analysisState:'injected',outcome:'reply_generated'}]})}});
const app=createApp({dataDir:process.env.QA_DATA,password:'action-fixture-password',startMonitor:false,napcat:{configured:false},dsh:{state:async()=>({status:'offline',source:'unavailable'})},runtimes:{gemini:binding('gemini'),grok:binding('grok')}});
app.server.listen(0,'127.0.0.1',()=>console.log(app.server.address().port));process.on('SIGTERM',async()=>{await app.close();process.exit(0)});"""
proc=subprocess.Popen(['node','--input-type=module','-e',script],cwd=root,env={**os.environ,'QA_DATA':data},stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
try:
 port=int(proc.stdout.readline().strip())
 with sync_playwright() as p:
  browser=p.chromium.launch(headless=True);page=browser.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  page.goto(f'http://127.0.0.1:{port}/#character/gemini/connection')
  page.get_by_label('管理密码',exact=True).fill('action-fixture-password');page.get_by_role('button',name='进入工作台').click()
  held=[]
  def delay(route):held.append(route)
  page.route('**/api/characters/*/test-connection',delay)
  def move(role,tab='connection'):
   page.evaluate('(hash)=>location.hash=hash',f'#character/{role}/{tab}')
   expect(page.locator('h1')).to_contain_text('Gemini' if role=='gemini' else 'Grok')
   expect(page.locator('#connection-form' if tab=='connection' else '#trace-list' if tab=='diagnostics' else '.detail-grid')).to_have_count(1)
  def request():
   page.get_by_role('button',name='测试已保存连接',exact=True).click();page.wait_for_timeout(100)
  def result(route,text,status=200):route.fulfill(status=status,content_type='application/json',body=json.dumps({'ok':True,'message':text,'ms':12} if status==200 else {'error':text}))
  expect(page.locator('#connection-form')).to_have_count(1)
  request();assert len(held)==1;move('grok');result(held.pop(),'GEMINI_STALE_SUCCESS');page.wait_for_timeout(100)
  expect(page.locator('#connection-result')).to_have_text('');expect(page.locator('#toasts')).not_to_contain_text('连接检查通过')
  # A stale failure must also stay quiet after changing role.
  request();assert len(held)==1;move('gemini');result(held.pop(),'GROK_STALE_ERROR',502);page.wait_for_timeout(100);expect(page.locator('#toasts')).not_to_contain_text('GROK_STALE_ERROR')
  # Revisit the same role/page while an older check is pending.
  request();assert len(held)==1;move('gemini','overview');move('gemini');result(held.pop(),'SAME_ROLE_OLD_PAGE');page.wait_for_timeout(100);expect(page.locator('#connection-result')).to_have_text('')
  # Two in-page requests return out of order; only the newer may commit.
  request();page.get_by_role('button',name='测试已保存连接',exact=True).dispatch_event('click');page.wait_for_timeout(100);assert len(held)==2
  result(held.pop(),'NEWEST_RESULT');expect(page.locator('#connection-result')).to_contain_text('NEWEST_RESULT');result(held.pop(),'OLDER_RESULT');page.wait_for_timeout(100);expect(page.locator('#connection-result')).to_contain_text('NEWEST_RESULT');expect(page.locator('#connection-result')).not_to_contain_text('OLDER_RESULT')
  page.evaluate("document.querySelector('#toasts').replaceChildren()")
  # Late diagnostic replay must not open a modal over another role's page.
  page.route('**/api/characters/gemini/diagnostics/replay',delay)
  move('gemini','diagnostics');page.get_by_role('button',name='用当前注释重分析',exact=True).click();page.wait_for_timeout(100);assert len(held)==1
  move('grok','diagnostics');held.pop().fulfill(status=200,content_type='application/json',body=json.dumps({'limitations':'GEMINI_LATE_REPLAY','before':None,'after':None,'added':[],'removed':[],'changed':[],'references':{'notes':[]}}));page.wait_for_timeout(100);expect(page.locator('#modal')).not_to_be_visible()
  # Late correction bundle also cannot replace the current role's UI.
  page.route('**/api/characters/gemini/learning',delay)
  move('gemini','diagnostics');page.get_by_role('button',name='纠正并用于后续对话',exact=True).click();page.wait_for_timeout(100);assert len(held)==1
  move('grok','diagnostics');held.pop().fulfill(status=200,content_type='application/json',body=json.dumps({'revision':1}));page.wait_for_timeout(100);expect(page.locator('#modal')).not_to_be_visible()
  assert errors==[],errors
  print(json.dumps({'passed':True,'checks':['cross-role connection success','cross-role connection failure','same-role page generation','out-of-order connection requests','late replay modal','late correction modal'],'pageErrors':errors}));browser.close()
finally:
 proc.terminate()
 try:proc.wait(timeout=5)
 except subprocess.TimeoutExpired:proc.kill();proc.wait()
 shutil.rmtree(data,ignore_errors=True)
