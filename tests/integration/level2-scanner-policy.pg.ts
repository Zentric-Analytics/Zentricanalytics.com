import crypto from 'node:crypto';
import path from 'node:path';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { prisma } from '../../src/lib/prisma';
import { POST } from '../../src/app/api/internal/hr/document-scan/route';
afterEach(()=>vi.unstubAllEnvs());afterAll(async()=>prisma.$disconnect());
it('never releases an S3 document through a synthetic generic callback on shared staging',async()=>{
 const u=new URL(process.env.DATABASE_URL!);expect([process.env.APP_ENV,u.hostname,u.port]).toEqual(['test','127.0.0.1','55439']);
 expect(['/za_mission_20261130', '/zentric_purge_acceptance_final', '/zentric_final_release_acceptance_20261214']).toContain(u.pathname);
 const[r]=await prisma.$queryRawUnsafe<Array<{directory:string}>>("SELECT current_setting('data_directory') AS directory");expect(path.resolve(r.directory)).toBe(path.resolve(process.env.LOCAL_TEST_POSTGRES_DATA_DIR ?? '../level2/ZA-LEVEL2-PRODUCTION-ACCEPTANCE-AND-RELEASE-READINESS/pg-data'));
 const run=crypto.randomUUID(),org=await prisma.hrOrganization.create({data:{slug:`l2-scan-${run}`,name:'Synthetic scan tenant'}}),user=await prisma.hrUser.create({data:{organizationId:org.id,email:`scan-${run}@example.test`,status:'ACTIVE'}}),employee=await prisma.hrEmployee.create({data:{organizationId:org.id,employeeNumber:'EMP1',legalFirstName:'Synthetic',lastName:'Scan'}}),doc=await prisma.hrEmployeeDocument.create({data:{organizationId:org.id,employeeId:employee.id,category:'OTHER',title:'Synthetic pending',createdById:user.id}}),version=await prisma.hrEmployeeDocumentVersion.create({data:{organizationId:org.id,documentId:doc.id,version:1,originalFileName:'synthetic.pdf',displayFileName:'synthetic.pdf',contentType:'application/pdf',sizeBytes:1,storageProvider:'aws-s3',storageBucket:'synthetic-not-a-real-bucket',storageKey:`synthetic/${run}`,storageVersionId:'synthetic-object-version',checksum:'synthetic-checksum',uploadedById:user.id}});
 const secret='synthetic-scan-policy-secret-'.repeat(4);vi.stubEnv('APP_ENV','staging');vi.stubEnv('DOCUMENT_SCANNER_SECRET',secret);vi.stubEnv('MALWARE_SCANNER_PROVIDER','');
 const response=await POST(new Request('http://localhost/api/internal/hr/document-scan',{method:'POST',headers:{authorization:`Bearer ${secret}`,'content-type':'application/json'},body:JSON.stringify({versionId:version.id,status:'CLEAN',provider:'synthetic',reason:'Synthetic callback is not managed malware certification'})}));
 expect(response.status).toBe(409);const row=await prisma.hrEmployeeDocumentVersion.findUniqueOrThrow({where:{id:version.id}});expect(row.scanStatus).toBe('PENDING');expect(row.releasedAt).toBeNull();expect(await prisma.hrAuditEvent.count({where:{entityId:version.id}})).toBe(0);
});
