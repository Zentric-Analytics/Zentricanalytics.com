const path=require('node:path'),{pathToFileURL}=require('node:url');
Object.assign(process.env,{APP_ENV:'staging',DATABASE_BACKUP_PROVIDER:'synthetic-policy-only',DATABASE_PITR_ENABLED:'true',BACKUP_LAST_RESTORE_TEST_AT:new Date().toISOString()});
if(process.argv[2]==='missing'){delete process.env.DATABASE_PITR_RETENTION_DAYS;delete process.env.DATABASE_BACKUP_RETENTION_DAYS;}
else if(process.argv[2]==='future'){process.env.DATABASE_PITR_RETENTION_DAYS='7';process.env.BACKUP_LAST_RESTORE_TEST_AT=new Date(Date.now()+86400000).toISOString();}
else throw Error('Choose missing/future synthetic config');
import(pathToFileURL(path.resolve('scripts/hr-backup-readiness.mjs')));
