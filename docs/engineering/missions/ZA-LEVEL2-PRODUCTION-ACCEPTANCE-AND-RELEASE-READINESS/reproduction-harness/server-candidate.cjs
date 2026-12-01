const path=require('node:path'),root=process.cwd();process.chdir(path.join(__dirname,'build-candidate-5'));
Object.assign(process.env,{NODE_ENV:'production',APP_ENV:'test',EMAIL_PROVIDER:'console',CONTACT_ENQUIRY_DELIVERY_ENABLED:'false',CONTACT_RETENTION_DELETE_ENABLED:'false',APPLICATION_BASE_URL:'http://localhost:3103'});
const originalFetch=globalThis.fetch;globalThis.fetch=async(input,options)=>{const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);if(['localhost','127.0.0.1'].includes(url.hostname)&&url.port==='3103')return originalFetch(input,options);throw Error('External fetch blocked in synthetic Level2 browser fixture');};
process.argv=[process.execPath,path.join(root,'node_modules/next/dist/bin/next'),'start','--hostname','127.0.0.1','--port','3103'];require(process.argv[1]);


