import tempfile,subprocess,time,json,shutil,urllib.request,os
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
expect.set_options(timeout=15000)
root=Path(__file__).resolve().parents[1]
temp=tempfile.mkdtemp(prefix='cohabit-followup-browser-')
proc=subprocess.Popen(['node','test/browser-fixture.mjs'],cwd=root,env={**os.environ,'QA_DATA':temp,'QA_FOLLOWUP':'1'},stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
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
  page.goto('http://127.0.0.1:6382/#character/dafeiyu/followup')
  page.get_by_label('管理密码',exact=True).fill('browser-test-only-12345')
  page.get_by_role('button',name='进入工作台').click()
  expect(page.get_by_role('heading',name='相处与约定',exact=True)).to_be_visible()
  expect(page.locator('.followup-feedback')).to_contain_text('避免例行催促')
  expect(page.locator('.followup-agreement')).to_contain_text('已约定 · 待办')
  page.get_by_role('button',name='审阅反馈',exact=True).click()
  page.get_by_label('应怎样调整相处方式',exact=True).fill('尊重这项偏好，只在对方主动谈起时关心')
  page.get_by_role('button',name='保存反馈审阅',exact=True).click()
  expect(page.locator('.followup-feedback')).to_contain_text('只在对方主动谈起时关心')
  page.get_by_role('button',name='审阅反馈',exact=True).click()
  page.get_by_label('启用此反馈',exact=True).uncheck()
  page.get_by_role('button',name='保存反馈审阅',exact=True).click()
  expect(page.locator('.followup-feedback')).to_contain_text('已停用或过期')
  page.get_by_role('button',name='人工核对与调整',exact=True).click()
  page.get_by_label('时间说明或日期',exact=True).fill('2026-11-02')
  page.get_by_label('核对后的状态',exact=True).select_option('done')
  page.get_by_label('核对或调整依据',exact=True).fill('测试管理者核验已收到对应链接')
  page.get_by_role('button',name='保存约定核对',exact=True).click()
  expect(page.locator('.followup-agreement')).to_contain_text('已确认收到或完成')
  expect(page.locator('.followup-agreement')).to_contain_text('2026-11-02')
  page.get_by_label('筛选约定状态',exact=True).select_option('agreed')
  expect(page.locator('.followup-agreement')).to_have_count(0)
  page.get_by_label('筛选约定状态',exact=True).select_option('done')
  expect(page.locator('.followup-agreement')).to_have_count(1)
  page.reload()
  expect(page.locator('.followup-agreement')).to_contain_text('已确认收到或完成')
  page.set_viewport_size({'width':390,'height':844})
  assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1')
  out=root/'test-results';out.mkdir(exist_ok=True)
  page.screenshot(path=str(out/'followup-mobile.png'),full_page=True,animations='disabled')
  assert not errors,errors
  browser.close()
 print(json.dumps({'passed':True,'checks':['effective feedback','review and disable','agreement manual evidence','date edit','status filter','restart persistence','mobile layout'],'consoleErrors':errors}))
finally:
 proc.terminate()
 try:proc.wait(timeout=5)
 except subprocess.TimeoutExpired:proc.kill()
 shutil.rmtree(temp,ignore_errors=True)
