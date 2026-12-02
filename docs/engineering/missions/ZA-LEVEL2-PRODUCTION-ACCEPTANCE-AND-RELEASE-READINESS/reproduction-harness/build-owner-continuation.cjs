const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const source=process.cwd(),target=path.join(__dirname,'build-owner-continuation-1');
if(fs.existsSync(target))throw Error('Build snapshot already exists; preserve it and use a new name.');
fs.mkdirSync(target);
for(const name of fs.readdirSync(source)){
 if(['.git','.next','node_modules','.hr-private','.private-uploads','coverage','test-results'].includes(name)||name.startsWith('.env')||name.endsWith('.tsbuildinfo'))continue;
 fs.cpSync(path.join(source,name),path.join(target,name),{recursive:true,filter:p=>!path.basename(p).startsWith('.env')});
}
fs.symlinkSync(path.join(source,'node_modules'),path.join(target,'node_modules'),'junction');
fs.writeFileSync(path.join(__dirname,'build-owner-continuation-1-receipt.json'),JSON.stringify({source,target,at:new Date().toISOString(),excluded:'actual dotenv files, git metadata, previous builds, private upload roots; synthetic environment only'},null,2));
const child=spawn(process.execPath,[path.join(source,'node_modules/next/dist/bin/next'),'build'],{cwd:target,env:{...process.env,NODE_ENV:'production'},stdio:'inherit',windowsHide:true});child.on('close',c=>process.exitCode=c??1);











