// Test preload: reject accidental external egress before opening a socket.
// A caught rejection still fails the process at its natural exit.
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
const allowed=host=>['localhost','127.0.0.1','::1','[::1]'].includes(String(host).toLowerCase());
let denied=0;
function reject(host){denied++;const e=Error('Test external network blocked: '+String(host));e.code='TEST_EXTERNAL_NETWORK';throw e;}
function requestHost(input){if(typeof input==='string'||input instanceof URL)return new URL(input).hostname;return input?.hostname||input?.host||'localhost';}
for(const module of [http,https])for(const key of ['request','get']){
 const original=module[key];module[key]=function(input,...args){const host=requestHost(input);if(!allowed(host))reject(host);return original.call(this,input,...args);};
}
const connect=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args){const a=Array.isArray(args[0])?args[0]:args,o=a[0];const host=typeof o==='object'?(o.host||o.hostname||'localhost'):typeof a[1]==='string'?a[1]:'localhost';if(typeof o==='string'||o?.path)reject('unix-socket');if(!allowed(host))reject(host);return connect.apply(this,args);};
const fetchImpl=globalThis.fetch;
globalThis.fetch=function(input,...args){const host=requestHost(input instanceof Request?input.url:input);if(!allowed(host))reject(host);return fetchImpl(input,...args);};
process.on('exit',()=>{if(denied){process.stderr.write(`TEST_NETWORK_GUARD: ${denied} unexpected external attempt(s)\n`);process.exitCode=1;}});
