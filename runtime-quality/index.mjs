// Read-only module. The host supplies authentication for module routes.
export default {
  id: 'runtime-quality', name: '运行质量', version: '0.1.0',
  description: '上下文规模与脱敏发送回执；不调用模型、不发消息',
  setup(api) {
    api.route('/status', async req => {
      if (req.method && req.method !== 'GET') return { ok: false, message: '仅支持只读查询' }
      const quality = api.core.hub?.quality
      if (typeof quality !== 'function') return { ok: false, message: '宿主尚未安装运行质量补丁' }
      return { ok: true, ...quality() }
    })
  },
}
