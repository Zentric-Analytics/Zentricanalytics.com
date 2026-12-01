import { expect, it } from 'vitest';
import { permitsSyntheticScanCallback, assertManagedScannerConfiguration } from '../src/lib/hr/documents/scan-callback-policy';
it.each(['production',' Production ','staging','unknown',''])('refuses synthetic scan callbacks in shared or unidentified environment %s',APP_ENV=>{
 expect(permitsSyntheticScanCallback({APP_ENV})).toBe(false);
});
it('admits only explicit local fixture environments without Render identity',()=>{
 expect(permitsSyntheticScanCallback({APP_ENV:'test'})).toBe(true);
 expect(permitsSyntheticScanCallback({APP_ENV:'development'})).toBe(true);
 expect(permitsSyntheticScanCallback({APP_ENV:'test',RENDER:'true'})).toBe(false);
 expect(permitsSyntheticScanCallback({APP_ENV:'test',RENDER_SERVICE_ID:'synthetic-shared-service'})).toBe(false);
});
it('requires an explicit managed scanner provider/account/region instead of trusting absent configuration',()=>{
 const configured={MALWARE_SCANNER_PROVIDER:'aws-guardduty-s3',AWS_ACCOUNT_ID:'123456789012',OBJECT_STORAGE_REGION:'us-east-1'};
 expect(()=>assertManagedScannerConfiguration(configured)).not.toThrow();
 for(const key of Object.keys(configured))expect(()=>assertManagedScannerConfiguration({...configured,[key]:''})).toThrow('configured');
 expect(()=>assertManagedScannerConfiguration({...configured,AWS_ACCOUNT_ID:'not-an-account'})).toThrow('configured');
});
