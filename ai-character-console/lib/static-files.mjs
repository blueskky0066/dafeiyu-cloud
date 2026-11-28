import {readFileSync} from 'node:fs';
import {join,extname} from 'node:path';
import {ApiError} from './adapters.mjs';

const files = new Set([
  'index.html','app.js','graphics.js','world-editor.js','learning-editor.js','diagnostics-editor.js',
  'life-editor.js','role-presentation.js','memory-editor.js','followup-editor.js','style.css','favicon.svg'
]);
const types = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.svg':'image/svg+xml'};

export function servePublicFile(req, res, path, root) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new ApiError('不支持的请求方法',405);
  const name = path === '/' ? 'index.html' : path.slice(1);
  if (!files.has(name)) throw new ApiError('页面不存在',404);
  const bytes = readFileSync(join(root,'public',name));
  res.writeHead(200, {'content-type': types[extname(name)], 'cache-control':'no-cache'});
  res.end(req.method === 'HEAD' ? undefined : bytes);
}
