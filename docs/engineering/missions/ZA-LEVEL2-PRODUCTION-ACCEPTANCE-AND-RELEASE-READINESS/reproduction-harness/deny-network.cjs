// Verification-only preload. Child-process IPC remains available to the test pool.
function denied(){throw Error('INDEPENDENT_VERIFICATION_NETWORK_DENIED');}
for(const [name,keys] of [['node:http',['request','get']],['node:https',['request','get']],['node:net',['connect','createConnection']],['node:tls',['connect']],['node:dgram',['createSocket']],['node:dns',['lookup','resolve','resolve4','resolve6','reverse']]]){const mod=require(name);for(const key of keys)mod[key]=denied;}
require('node:net').Socket.prototype.connect=denied;require('node:net').Server.prototype.listen=denied;globalThis.fetch=denied;require('node:module').syncBuiltinESMExports();
