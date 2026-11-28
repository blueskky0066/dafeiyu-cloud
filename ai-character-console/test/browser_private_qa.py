import tempfile,subprocess,time,json,shutil,urllib.request,os
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
expect.set_options(timeout=15000)
root=Path(__file__).resolve().parents[1]
temp=tempfile.mkdtemp(prefix='cohabit-private-browser-')
proc=subprocess.Popen(['node','test/browser-fixture.mjs'],cwd=root,env={**os.environ,'QA_DATA':temp,'QA_PRIVATE':'1'},stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
errors=[]
try:
 for _ in range(70):
  try: urllib.request.urlopen('http://127.0.0.1:6382/api/health',timeout=1);break
  except Exception: time.sleep(.1)
 with sync_playwright() as p:
  browser=p.chromium.launch(headless=True)
  page=browser.new_page(viewport={'width':1440,'height':1000})
  page.on('pageerror',lambda err:errors.append(str(err)))
  page.on('console',lambda msg:errors.append(msg.text) if msg.type=='error' else None)
  page.goto('http://127.0.0.1:6382/#character/dafeiyu/memories')
  page.get_by_label('管理密码',exact=True).fill('browser-test-only-12345')
  page.get_by_role('button',name='进入工作台').click()
  page.get_by_role('button',name='纠正与转述设置',exact=True).click()
  page.get_by_label('准确的记忆内容',exact=True).fill('这次是打字失误，不能推断为固定习惯')
  page.get_by_label('这件事的性质',exact=True).select_option('inference')
  page.get_by_label('私密程度',exact=True).select_option('ordinary')
  page.get_by_label('转述方式',exact=True).select_option('consider')
  page.get_by_role('button',name='保存纠正与转述设置',exact=True).click()
  expect(page.locator('.memory-card')).to_contain_text('这次是打字失误，不能推断为固定习惯')
  expect(page.locator('.memory-card')).to_contain_text('由她结合关系判断')
  page.get_by_role('link',name='聊天诊断',exact=True).click()
  page.get_by_label('聊天场景',exact=True).select_option('private:')
  expect(page.locator('.trace-card')).to_have_count(1)
  expect(page.get_by_text('私聊被动诊断 · 不额外调用分析模型',exact=False)).to_be_visible()
  page.get_by_text('这一轮收到的后续私聊补充（1条）',exact=True).click()
  expect(page.get_by_text('我是打错了',exact=True)).to_be_visible()
  page.get_by_text('本轮准备的记忆与转述边界',exact=True).click()
  expect(page.get_by_text('结合关系与在场者判断',exact=False)).to_be_visible()
  expect(page.get_by_role('button',name='用当前注释重分析',exact=True)).to_have_count(0)
  page.set_viewport_size({'width':390,'height':844})
  assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
  out=root/'test-results';out.mkdir(exist_ok=True)
  page.screenshot(path=str(out/'private-diagnostics-mobile.png'),full_page=True,animations='disabled')
  assert not errors,errors
  browser.close()
 print(json.dumps({'passed':True,'checks':['memory correction','social disclosure setting','private filter','steering evidence','memory preparation boundary','passive no fake replay','mobile layout'],'consoleErrors':errors}))
finally:
 proc.terminate()
 try:proc.wait(timeout=5)
 except subprocess.TimeoutExpired:proc.kill()
 shutil.rmtree(temp,ignore_errors=True)
