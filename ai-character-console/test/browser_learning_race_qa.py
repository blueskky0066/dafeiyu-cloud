import json,os,shutil,subprocess,tempfile,time,urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
root=Path(__file__).resolve().parents[1];data=tempfile.mkdtemp(prefix='final-console-learning-')
script="""import {createApp} from './server.mjs';
const binding=id=>({napcat:{configured:false},dsh:{state:async()=>({status:'online',source:'live',modules:[{id:'social-learning'}]}),learning:async path=>path==='bundle'?{revision:1,notes:[],recent:[],candidates:[],chats:['group:12345'],lastRecall:[]}:({text:id+'-private-preview'}),call:async()=>({items:[]}),conversations:async()=>[]}});
const app=createApp({dataDir:process.env.QA_DATA,password:'review-only-password',startMonitor:false,dsh:{state:async()=>({status:'offline',source:'unavailable'})},runtimes:{gemini:binding('gemini'),grok:binding('grok')}});
app.server.listen(6392,'127.0.0.1');process.on('SIGTERM',async()=>{await app.close();process.exit(0)});"""
proc=subprocess.Popen(['node','--input-type=module','-e',script],cwd=root,env={**os.environ,'QA_DATA':data},stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
try:
 for _ in range(50):
  try:urllib.request.urlopen('http://127.0.0.1:6392/api/health',timeout=1);break
  except Exception:time.sleep(.1)
 with sync_playwright() as p:
  browser=p.chromium.launch(headless=True);page=browser.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  page.goto('http://127.0.0.1:6392/#character/gemini/learning')
  page.get_by_label('管理密码',exact=True).fill('review-only-password');page.get_by_role('button',name='进入工作台').click()
  expect(page.locator('#learning-preview')).to_be_visible()
  held=[]
  def delay(route):held.append((route,route.fetch()))
  page.route('**/api/characters/gemini/learning/preview',delay)
  page.locator('#learning-preview-text').fill('only-gemini')
  page.get_by_role('button',name='查看会参考哪些解释').click();page.wait_for_timeout(100);assert len(held)==1
  page.evaluate("location.hash='#character/grok/learning'")
  expect(page.locator('h1')).to_contain_text('Grok');expect(page.locator('#learning-preview')).to_be_visible()
  route,response=held.pop();route.fulfill(response=response)
  page.wait_for_timeout(100)
  expect(page.locator('#learning-preview-result')).to_have_text('')
  page.locator('#learning-preview-text').fill('only-grok')
  page.get_by_role('button',name='查看会参考哪些解释').click()
  expect(page.locator('#learning-preview-result')).to_have_text('grok-private-preview')
  # Same-page requests resolve out of order: only the newest may render.
  page.route('**/api/characters/grok/learning/preview',delay)
  page.locator('#learning-preview-text').fill('older')
  page.get_by_role('button',name='查看会参考哪些解释').click()
  page.wait_for_timeout(100);assert len(held)==1
  page.locator('#learning-preview-text').fill('newer')
  page.get_by_role('button',name='查看会参考哪些解释').click()
  page.wait_for_timeout(100);assert len(held)==2
  route,response=held.pop()
  route.fulfill(status=200,content_type='application/json',body=json.dumps({'text':'newest-preview'}))
  expect(page.locator('#learning-preview-result')).to_have_text('newest-preview')
  route,response=held.pop()
  route.fulfill(status=200,content_type='application/json',body=json.dumps({'text':'obsolete-preview'}))
  page.wait_for_timeout(100)
  expect(page.locator('#learning-preview-result')).to_have_text('newest-preview')
  # Leave and return to the same role/tab; disconnected nodes stay untouched.
  page.locator('#learning-preview-text').fill('old-page')
  page.get_by_role('button',name='查看会参考哪些解释').click()
  page.wait_for_timeout(100);assert len(held)==1
  page.evaluate("location.hash='#character/grok/overview'")
  expect(page.get_by_role('heading',name='角色档案',exact=True)).to_be_visible()
  page.evaluate("location.hash='#character/grok/learning'")
  expect(page.locator('#learning-preview')).to_be_visible()
  route,response=held.pop();route.fulfill(response=response)
  page.wait_for_timeout(100)
  expect(page.locator('#learning-preview-result')).to_have_text('')
  assert errors==[],errors
  print(json.dumps({'passed':True,'checks':['cross-role preview','current-role preview','request ordering','same-role page generation'],'heading':page.locator('h1').inner_text(),'preview':page.locator('#learning-preview-result').inner_text(),'pageErrors':errors},ensure_ascii=False));browser.close()
finally:
 proc.terminate()
 try:proc.wait(timeout=5)
 except subprocess.TimeoutExpired:proc.kill()
 shutil.rmtree(data,ignore_errors=True)
