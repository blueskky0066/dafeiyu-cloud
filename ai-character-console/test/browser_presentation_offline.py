"""Render the real life editor without a server; speech is a deterministic local fake."""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    public = ROOT / 'ai-character-console/public'
    # Only the module-loader syntax changes; all rendering and binding code is production code.
    presentation = (public / 'role-presentation.js').read_text().replace('export ', '')
    editor = (public / 'life-editor.js').read_text().split('\n', 1)[1].replace('export ', '')
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={'width': 1180, 'height': 1000})
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.route('**/*', lambda route: route.abort())
        page.set_content('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body><main class="content" id="detail-body"></main></body></html>')
        page.add_style_tag(content=(public / 'style.css').read_text())
        page.evaluate('''() => {
          window.calls = []; window.cancels = 0; window.voiceListeners = new Set();
          window.localVoices = [{lang: 'zh-CN', localService: true}];
          Object.defineProperty(window, 'speechSynthesis', {value: {
            getVoices: () => window.localVoices,
            speak: u => window.calls.push({text: u.text, local: u.voice.localService}),
            cancel: () => window.cancels++,
            addEventListener: (k, cb) => window.voiceListeners.add(cb),
            removeEventListener: (k, cb) => window.voiceListeners.delete(cb),
          }});
          Object.defineProperty(window, 'SpeechSynthesisUtterance', {value: class {constructor(text) {this.text = text}}});
        }''')
        page.add_script_tag(content=presentation + '\n' + editor)
        page.evaluate('''() => {
          const old = new Date(Date.now() - 48 * 3600000).toISOString(), now = new Date().toISOString();
          window.bundle = {persona: {name: '小鱼', body: '沿用现有人格。'}, profileVersion: 0,
            profile: {fields: {}, fieldSources: {}}, chats: ['private:12345', 'group:67890'], proposals: [], history: [],
            states: [{chatId: 'private:12345', version: 1, scene: '窗边书桌', activity: '修补一本还没读完的旧书', mood: '安静、专注', updatedAt: old,
              fieldSources: {mood: {at: now}}, threads: [{id: 'book', title: '旧书还差最后两页', status: 'ongoing'}]},
              {chatId: 'group:67890', version: 1, scene: '阳台', activity: '给薄荷浇水', mood: '轻松', updatedAt: now, threads: []}]};
          window.render = () => {
            document.querySelector('#detail-body').innerHTML = lifePage(window.bundle, 'role-a');
            bindLife(window.bundle, {path: 'role-a', api: () => {throw Error('Unexpected API mutation')},
              showModal: () => {}, modal: {}, act: fn => fn(), toast: () => {}, navigate: () => {}});
          };
          window.render();
        }''')
        card = page.locator('.role-presentation')
        assert page.evaluate('calls.length') == 0
        assert '上次记录' in card.inner_text()
        page.locator('[data-role-theme]').select_option('forest')
        assert card.get_attribute('data-theme') == 'forest'
        card.screenshot(path=str(args.output / 'presentation-desktop.png'))
        page.locator('[data-role-speak]').click()
        assert page.evaluate('calls[0].local') is True
        assert '虚构近况' in page.evaluate('calls[0].text')
        assert '上次记录的场景' in page.evaluate('calls[0].text')
        page.locator('#life-chat').select_option('group:67890')
        assert page.evaluate('cancels') == 1
        assert '薄荷' in card.inner_text() and '旧书' not in card.inner_text()
        page.locator('[data-role-speak]').click()
        assert '薄荷' in page.evaluate('calls[1].text')
        page.evaluate("document.querySelector('#detail-body').innerHTML = ''")
        page.wait_for_function('cancels === 2 && voiceListeners.size === 0')
        page.evaluate('render()')
        page.set_viewport_size({'width': 390, 'height': 844})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        card.screenshot(path=str(args.output / 'presentation-mobile.png'))
        page.evaluate("localVoices = [{lang: 'zh-CN', localService: false}]; voiceListeners.forEach(fn => fn())")
        assert page.locator('[data-role-speak]').is_disabled()
        page.evaluate("bundle.persona.name = '<img src=x onerror=alert(1)>'; bundle.states[1].scene = '<script>evil()</script>'; render()")
        assert page.locator('.role-presentation img, .role-presentation script').count() == 0
        assert '<script>evil()</script>' in card.inner_text()
        assert not errors, errors
        browser.close()
    print(json.dumps({'status': 'passed', 'checks': ['manual-local-speech', 'chat-switch', 'dispose', 'themes', 'staleness', 'mobile-overflow', 'escaping'],
                      'limitations': 'No HTTP routes, real system speech, or production host exercised.'}))


if __name__ == '__main__':
    main()
