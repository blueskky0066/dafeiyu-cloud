import json,os,shutil,subprocess,tempfile,time,urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
root=Path(__file__).resolve().parents[1]
data=tempfile.mkdtemp(prefix='final-console-')
script="""import {createApp} from './server.mjs';
const app=createApp({dataDir:process.env.QA_DATA,password:'review-only-password',startMonitor:false,dsh:{state:async()=>({status:'offline',source:'unavailable'})}});
app.store.addMemory('gemini','GEMINI_PRIVATE_MEMORY');app.store.addMemory('grok','GROK_PRIVATE_MEMORY');
app.server.listen(6391,'127.0.0.1');process.on('SIGTERM',async()=>{await app.close();process.exit(0)});"""
proc=subprocess.Popen(['node','--input-type=module','-e',script],cwd=root,env={**os.environ,'QA_DATA':data},stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
try:
 for _ in range(50):
  try: urllib.request.urlopen('http://127.0.0.1:6391/api/health',timeout=1);break
  except Exception: time.sleep(.1)
 with sync_playwright() as p:
  browser=p.chromium.launch(headless=True);page=browser.new_page();errors=[]
  page.on('pageerror',lambda e:errors.append(str(e)))
  page.goto('http://127.0.0.1:6391/#character/grok/memories')
  page.get_by_label('管理密码',exact=True).fill('review-only-password');page.get_by_role('button',name='进入工作台').click()
  expect(page.locator('#memory-list')).to_contain_text('GROK_PRIVATE_MEMORY')
  held=[]
  def wait_for_held_response():
   deadline=time.monotonic()+5
   while not held and time.monotonic()<deadline:page.wait_for_timeout(20)
   assert len(held)==1,'expected one captured authenticated memory response'
  def delay(route):
   # Keep the actual authenticated response and only delay browser delivery.
   held.append((route,route.fetch()))
  page.route('**/api/characters/gemini/memories',delay)
  page.evaluate("location.hash='#character/gemini/memories'")
  wait_for_held_response()
  page.evaluate("location.hash='#character/grok/memories'")
  expect(page.locator('h1')).to_contain_text('Grok')
  expect(page.locator('#memory-list')).to_contain_text('GROK_PRIVATE_MEMORY')
  route,response=held.pop();route.fulfill(response=response)
  page.wait_for_timeout(100)
  page.get_by_label('搜索记忆').fill('PRIVATE_MEMORY')
  expect(page.locator('#memory-list')).to_contain_text('GROK_PRIVATE_MEMORY')
  expect(page.locator('#memory-list')).not_to_contain_text('GEMINI_PRIVATE_MEMORY')
  page.get_by_label('搜索记忆').fill('GEMINI_PRIVATE_MEMORY')
  expect(page.locator('#memory-list')).to_contain_text('还没有记忆')
  # An earlier page for the same role must not replace a newer page's data.
  page.unroute('**/api/characters/gemini/memories',delay)
  held=[]
  def first_only(route):
   if not held: held.append((route,route.fetch()))
   else: route.continue_()
  page.route('**/api/characters/grok/memories',first_only)
  page.evaluate("location.hash='#character/grok/overview'")
  expect(page.get_by_role('heading',name='角色档案',exact=True)).to_be_visible()
  page.evaluate("location.hash='#character/grok/memories'")
  wait_for_held_response()
  page.evaluate("location.hash='#character/grok/overview'")
  expect(page.get_by_role('heading',name='角色档案',exact=True)).to_be_visible()
  page.evaluate("location.hash='#character/grok/memories'")
  expect(page.locator('#memory-list')).to_contain_text('GROK_PRIVATE_MEMORY')
  route,response=held.pop()
  route.fulfill(status=200,content_type='application/json',body=json.dumps({'items':[{'id':'old','text':'OLD_SAME_ROLE_MEMORY'}],'source':'local'}))
  page.wait_for_timeout(100)
  page.get_by_label('搜索记忆').fill('MEMORY')
  expect(page.locator('#memory-list')).to_contain_text('GROK_PRIVATE_MEMORY')
  expect(page.locator('#memory-list')).not_to_contain_text('OLD_SAME_ROLE_MEMORY')
  assert errors==[],errors
  print(json.dumps({'passed':True,'checks':['cross-role memory state and search','same-role page generation'],'heading':page.locator('h1').inner_text(),'displayed_memory':page.locator('#memory-list').inner_text(),'pageErrors':errors},ensure_ascii=False))
  browser.close()
finally:
 proc.terminate()
 try:proc.wait(timeout=5)
 except subprocess.TimeoutExpired:proc.kill()
 shutil.rmtree(data,ignore_errors=True)
