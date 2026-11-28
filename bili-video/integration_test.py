import unittest,tempfile,subprocess,json,os
from pathlib import Path
from prepare_life_integration import prepare
ROOT=Path(__file__).resolve().parent
class IntegrationPreparation(unittest.TestCase):
    def source(self):
        mcp='ADMIN_KEEP = 1\n_FULL_BVS_PER_RUN = set()\n# old full tool\n_VISION_BVS_PER_RUN = set()\nasync def bili_ledger_read():\n    return _read_home("seen.md", 30000) or "（判重表为空；可通过 bili_ledger_mark 初始化）"\n# OTHER_FUNCTIONS_KEEP\n'
        life="const ADMIN_KEEP=1;const p=()=>`本机已接入完整视频后台，不要整个轮次惯性拒绝。${buildVisionPrompt(cfg.visionPrompt)}`;\nif (cfg.visionEnabled) list.push('bili_full_video')\n// OTHER_FUNCTIONS_KEEP"
        vision="export function normalizeVisionPrompt(v){return typeof v==='string'?v.replace(/\\r\\n?/g,'\\n').replace(/\\0/g,'').trim():'';}\nexport function buildVisionPrompt(customPrompt = '') {return 'OLD_PREVIEW_LIMIT_3:' + normalizeVisionPrompt(customPrompt);}\n"
        return mcp,life,vision
    def test_exact_transformation_is_idempotent_and_preserves_other_capabilities(self):
        mcp,life,vision=self.source();out=prepare(mcp,mcp,life,vision);self.assertEqual(out['mcp'],out['vendor']);self.assertIn('ADMIN_KEEP',out['life']);self.assertIn('OTHER_FUNCTIONS_KEEP',out['mcp']);self.assertIn('bili_pending_reports',out['life']);self.assertIn('bili_full_video_ack',out['mcp']);self.assertEqual(prepare(out['mcp'],out['vendor'],out['life'],out['vision']),out)
        with self.assertRaises(ValueError):prepare(mcp,mcp+'changed',life,vision)
        with self.assertRaises(ValueError):prepare('unknown','unknown',life,vision)
    def test_full_and_preview_modes_have_distinct_budgets_while_preview_output_is_unchanged(self):
        mcp,life,vision=self.source();out=prepare(mcp,mcp,life,vision)
        with tempfile.TemporaryDirectory()as directory:
            a=Path(directory)/'before.mjs';b=Path(directory)/'after.mjs';a.write_text(vision);b.write_text(out['vision'])
            code="import assert from'node:assert/strict';const before=await import(process.argv[1]),after=await import(process.argv[2]);for(const value of ['', 'custom', 'a\\r\\nb'])assert.equal(before.buildVisionPrompt(value),after.buildVisionPrompt(value));const full=after.buildVisionPrompt('',{mode:'full'});assert.match(full,/全时间轴/);assert.doesNotMatch(full,/OLD_PREVIEW_LIMIT_3/);assert.match(full,/不套用旧预览/);"
            r=subprocess.run(['node','--input-type=module','-e',code,a.as_uri(),b.as_uri()],capture_output=True,text=True)
            self.assertEqual(r.returncode,0,r.stderr)
if __name__=='__main__':unittest.main()
