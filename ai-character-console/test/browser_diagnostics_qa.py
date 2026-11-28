import tempfile,subprocess,time,json,shutil,urllib.request,os
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
root=Path(__file__).resolve().parents[1]
temp=tempfile.mkdtemp(prefix='cohabit-diagnostics-browser-')
proc=subprocess.Popen(['node','test/browser-fixture.mjs'],cwd=root,env={**os.environ,'QA_DATA':temp},stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
errors=[]
try:
 for _ in range(50):
  try: urllib.request.urlopen('http://127.0.0.1:6382/api/health',timeout=1);break
  except Exception: time.sleep(.1)
 with sync_playwright() as p:
  browser=p.chromium.launch(headless=True)
  page=browser.new_page(viewport={'width':1440,'height':1000})
  page.on('pageerror',lambda err:errors.append(str(err)))
  page.on('console',lambda msg:errors.append(msg.text) if msg.type=='error' else None)
  page.route('**/learning/image/*',lambda route:route.fulfill(status=200,content_type='image/png',body=__import__('base64').b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=')))
  page.goto('http://127.0.0.1:6382/#character/dafeiyu/diagnostics')
  page.get_by_label('管理密码',exact=True).fill('browser-test-only-12345')
  page.get_by_role('button',name='进入工作台').click()
  page.get_by_text('她为什么这么回？查看当轮参考资料',exact=True).click()
  expect(page.get_by_text('分析器收到的人工解释',exact=True)).to_be_visible()
  expect(page.get_by_text('当轮未命中人工解释。',exact=True)).to_be_visible()
  page.get_by_role('button',name='标注这轮',exact=True).click()
  page.get_by_label('你的判断',exact=True).select_option('像客服')
  page.get_by_label('补充说明',exact=True).fill('太像套话，应该接这句调侃')
  page.get_by_role('button',name='保存标注',exact=True).click()
  expect(page.get_by_text('已标注：像客服 · 太像套话，应该接这句调侃',exact=True)).to_be_visible()
  page.get_by_role('button',name='纠正并用于后续对话',exact=True).click()
  page.get_by_label('关联本轮表情',exact=True).select_option('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
  page.get_by_label('正确含义、适用场景与例外',exact=True).fill('熟人调侃，不是真生气；换语境不能照搬')
  page.get_by_role('button',name='保存并用于后续对话',exact=True).click()
  page.get_by_role('button',name='用当前注释重分析',exact=True).click()
  expect(page.get_by_role('heading',name='当前重新理解',exact=True)).to_be_visible()
  expect(page.get_by_text('熟人调侃',exact=True)).to_be_visible()
  expect(page.get_by_text('熟人调侃，不是真生气；换语境不能照搬',exact=True)).to_be_visible()
  page.set_viewport_size({'width':390,'height':844})
  assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1')
  (root/'test-results').mkdir(exist_ok=True)
  page.screenshot(path=str(root/'test-results/diagnostics-replay-mobile.png'),full_page=True)
  assert not errors,errors
  browser.close()
 print(json.dumps({'passed':True,'checks':['source snapshot','quality label','sticker correction','analysis comparison','mobile layout'],'consoleErrors':errors}))
finally:
 proc.terminate()
 try:proc.wait(timeout=5)
 except subprocess.TimeoutExpired:proc.kill()
 shutil.rmtree(temp,ignore_errors=True)
