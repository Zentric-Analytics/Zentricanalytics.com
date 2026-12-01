import crypto from 'node:crypto';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
const state=vi.hoisted(()=>({cookies:new Map<string,string>()}));
vi.mock('next/headers',()=>({cookies:async()=>({get:(k:string)=>state.cookies.has(k)?{value:state.cookies.get(k)!}:undefined,set:(k:string,v:string)=>state.cookies.set(k,v)})}));
vi.mock('next/cache',()=>({revalidatePath:vi.fn()}));
vi.mock('next/navigation',()=>({redirect:()=>{throw new Error('TEST_REDIRECT');},forbidden:()=>{throw new Error('TEST_FORBIDDEN');}}));
import { prisma } from '../../src/lib/prisma';
import { createHrSession } from '../../src/lib/hr/auth/session';
import { sealHrCredential } from '../../src/lib/hr/auth/crypto';
import EmployeeProfilePage from '../../src/app/hr/employee/profile/page';
import { updateSelfProfileAction } from '../../src/app/hr/employee/profile/actions';
import { GET as exportReport } from '../../src/app/api/hr/reports/[report]/route';
import SupervisorLayout from '../../src/app/hr/supervisor/layout';
import { captureClockEvent, createDraftTimesheet } from '../../src/lib/hr/time/commands';
import { createTimesheetAction } from '../../src/app/hr/employee/time/actions';
beforeEach(async()=>{state.cookies.clear();const u=new URL(process.env.DATABASE_URL!);expect([process.env.APP_ENV,u.hostname,u.port,u.pathname]).toEqual(['test','127.0.0.1','55439','/za_mission_20261130']);const[r]=await prisma.$queryRawUnsafe<Array<{directory:string}>>("SELECT current_setting('data_directory') AS directory");expect(path.resolve(r.directory)).toBe(path.resolve('../level2/ZA-LEVEL2-PRODUCTION-ACCEPTANCE-AND-RELEASE-READINESS/pg-data'));});
afterAll(async()=>prisma.$disconnect());
async function fixture(){
 const run=crypto.randomUUID(),org=await prisma.hrOrganization.create({data:{slug:`l2-profile-${run}`,name:'Synthetic profile tenant'}}),role=await prisma.hrRole.create({data:{organizationId:org.id,key:'EMPLOYEE',name:'Synthetic self-service role'}}),permission=await prisma.hrPermission.create({data:{organizationId:org.id,key:'employee.update_self'}});await prisma.hrRolePermission.create({data:{roleId:role.id,permissionId:permission.id}});
 const user=await prisma.hrUser.create({data:{organizationId:org.id,email:`profile-${run}@example.test`,status:'ACTIVE'}});await prisma.hrUserRole.create({data:{userId:user.id,roleId:role.id}});
 const employee=await prisma.hrEmployee.create({data:{organizationId:org.id,userId:user.id,employeeNumber:'EMP1',legalFirstName:'Synthetic',lastName:'Profile',hireDate:new Date('2026-01-01Z'),employmentStatus:'ACTIVE'}}),department=await prisma.hrDepartment.create({data:{organizationId:org.id,code:'ENG',name:'Synthetic department'}});
 const positions=await Promise.all(['Current placement','Future placement'].map((title,i)=>prisma.hrPosition.create({data:{organizationId:org.id,departmentId:department.id,code:`P${i}`,title}})));
 const now=Date.now(),boundary=new Date(now+30*86400000),current=await prisma.hrEmployeeAssignment.create({data:{organizationId:org.id,employeeId:employee.id,departmentId:department.id,positionId:positions[0].id,employmentType:'FULL_TIME',effectiveFrom:new Date(now-30*86400000),effectiveTo:boundary,status:'ENDED',reason:'synthetic:preclosed',createdById:user.id}});
 await prisma.hrEmployeeAssignment.create({data:{organizationId:org.id,employeeId:employee.id,departmentId:department.id,positionId:positions[1].id,employmentType:'FULL_TIME',effectiveFrom:boundary,reason:'synthetic:future',createdById:user.id}});
 const supervisor=await prisma.hrEmployee.create({data:{organizationId:org.id,employeeNumber:'SUP',legalFirstName:'Current',lastName:'Supervisor',employmentStatus:'ACTIVE'}});
 await prisma.hrSupervisorAssignment.create({data:{organizationId:org.id,supervisorEmployeeId:supervisor.id,assignedEmployeeId:employee.id,assignmentType:'DIRECT_REPORT',effectiveFrom:new Date(now-86400000),effectiveTo:boundary,status:'ENDED',capabilities:['supervisor.read_team'],assignedByUserId:user.id,reason:'synthetic:preclosed-supervisor'}});
 await createHrSession(user.id);return{org,user,employee,current};
}
it('renders the effective preclosed placement and supervisor, never the scheduled successor, with stable date labels',async()=>{
 await fixture();const html=renderToStaticMarkup(await EmployeeProfilePage());
 expect(html).toContain('Current placement');expect(html).not.toContain('Future placement');expect(html).toContain('Current Supervisor');expect(html).toContain('Hire date (UTC)');expect(html).toContain('2026-01-01');
});
it('does not present expired history or future-only placements as current',async()=>{
 const f=await fixture();await prisma.hrEmployeeAssignment.update({where:{id:f.current.id},data:{effectiveTo:new Date(Date.now()-86400000)}});
 const html=renderToStaticMarkup(await EmployeeProfilePage());expect(html).not.toContain('Current placement');expect(html).not.toContain('Future placement');
});
it('updates only authenticated self-service fields and tenant, ignoring supplied identity and protected fields',async()=>{
 const foreign=await fixture();const f=await fixture(),form=new FormData();for(const[k,v]of Object.entries({preferredName:'Updated synthetic name',phone:'+1 202 555 0142',employeeId:foreign.employee.id,organizationId:foreign.org.id,legalFirstName:'Forbidden replacement'}))form.set(k,v);
 await updateSelfProfileAction(form);const own=await prisma.hrEmployee.findUniqueOrThrow({where:{id:f.employee.id}}),other=await prisma.hrEmployee.findUniqueOrThrow({where:{id:foreign.employee.id}});
 expect(own.preferredName).toBe('Updated synthetic name');expect(own.legalFirstName).toBe('Synthetic');expect(other.preferredName).toBeNull();
 const audit=await prisma.hrAuditEvent.findMany({where:{entityId:f.employee.id,action:'hr.employee.self_profile.updated'}});expect(audit).toHaveLength(1);expect(audit[0].actorUserId).toBe(f.user.id);expect(audit[0].organizationId).toBe(f.org.id);
});
it('exports current department placement and headcount, excluding scheduled successors and foreign rows',async()=>{
 const foreign=await fixture();await prisma.hrDepartment.updateMany({where:{organizationId:foreign.org.id},data:{name:'FOREIGN-SENTINEL'}});
 const f=await fixture(),grant=await prisma.hrUserRole.findFirstOrThrow({where:{userId:f.user.id}});
 for(const key of ['report.export','employee.read_all']){const permission=await prisma.hrPermission.create({data:{organizationId:f.org.id,key}});await prisma.hrRolePermission.create({data:{roleId:grant.roleId,permissionId:permission.id}});}
 await prisma.hrUser.update({where:{id:f.user.id},data:{mfaEnabled:true,mfaSecretEncrypted:sealHrCredential('JBSWY3DPEHPK3PXP')}});
 const response=await exportReport(new Request('http://localhost/api/hr/reports/departments'),{params:Promise.resolve({report:'departments'})});expect(response.status).toBe(200);
 const body=await response.text();expect(body).toContain('Current placement');expect(body).not.toContain('Future placement');expect(body).not.toContain('FOREIGN-SENTINEL');
 const headcount=await exportReport(new Request('http://localhost/api/hr/reports/headcount'),{params:Promise.resolve({report:'headcount'})});expect(await headcount.text()).toContain('Synthetic department');
 expect(await prisma.hrAuditEvent.count({where:{organizationId:f.org.id,action:'hr.report.exported'}})).toBe(2);
});
it('captures and replays time against the effective preclosed placement while rejecting a foreign or expired assignment',async()=>{
 const foreign=await fixture(),f=await fixture(),person=await prisma.hrPerson.create({data:{organizationId:f.org.id,identityKeyHash:crypto.randomUUID()}});
 const relationship=await prisma.hrWorkRelationship.create({data:{organizationId:f.org.id,personId:person.id,employeeId:f.employee.id,relationshipRef:'SYNTHETIC',startedAt:f.current.effectiveFrom}});
 const policy=await prisma.hrTimePolicy.create({data:{organizationId:f.org.id,code:'SYNTHETIC',name:'Synthetic clock policy'}});
 const version=await prisma.hrTimePolicyVersion.create({data:{timePolicyId:policy.id,version:1,trackingMode:'CLOCK',timezone:'Africa/Lagos',effectiveFrom:f.current.effectiveFrom,publishedAt:new Date(),createdById:f.user.id}});
 const now=new Date(),context={organizationId:f.org.id,actorUserId:f.user.id,actorRole:'EMPLOYEE'},input={employeeId:f.employee.id,workRelationshipId:relationship.id,assignmentId:f.current.id,timePolicyVersionId:version.id,eventType:'CLOCK_IN' as const,source:'EMPLOYEE_WEB' as const,occurredAt:now,timezone:'Africa/Lagos',localDate:new Date(now.toISOString().slice(0,10)+'T00:00:00Z'),localTime:'12:00',utcOffsetMinutes:60,idempotencyKey:crypto.randomUUID(),maximumOfflineDelayMin:1440,maximumFutureSkewMin:5};
 const first=await captureClockEvent(context,input),replay=await captureClockEvent(context,input);expect(first.event.id).toBe(replay.event.id);expect(replay.replayed).toBe(true);
 await expect(captureClockEvent(context,{...input,assignmentId:foreign.current.id,idempotencyKey:crypto.randomUUID()})).rejects.toThrow('tenant-scoped employment assignment');
 await prisma.hrEmployeeAssignment.update({where:{id:f.current.id},data:{effectiveTo:new Date(now.getTime()-1000)}});
 await expect(captureClockEvent(context,{...input,idempotencyKey:crypto.randomUUID()})).rejects.toThrow('tenant-scoped employment assignment');
 expect(await prisma.hrTimeEvent.count({where:{organizationId:f.org.id}})).toBe(1);expect(await prisma.hrAuditEvent.count({where:{organizationId:f.org.id,action:'hr.time.event.captured'}})).toBe(1);
});
it('binds a timesheet to the placement effective during its period rather than the future successor',async()=>{
 const f=await fixture(),grant=await prisma.hrUserRole.findFirstOrThrow({where:{userId:f.user.id}}),permission=await prisma.hrPermission.create({data:{organizationId:f.org.id,key:'time.timesheet.submit'}});await prisma.hrRolePermission.create({data:{roleId:grant.roleId,permissionId:permission.id}});
 const person=await prisma.hrPerson.create({data:{organizationId:f.org.id,identityKeyHash:crypto.randomUUID()}}),relationship=await prisma.hrWorkRelationship.create({data:{organizationId:f.org.id,personId:person.id,employeeId:f.employee.id,relationshipRef:'SYNTHETIC-SHEET',startedAt:f.current.effectiveFrom}});
 const periodStart=new Date(Date.now()-86400000),periodEnd=new Date(),form=new FormData();for(const[k,v]of Object.entries({periodStart:periodStart.toISOString(),periodEnd:periodEnd.toISOString(),totalMinutes:'60',comment:'Synthetic period'}))form.set(k,v);
 await createTimesheetAction(form);const sheet=await prisma.hrTimesheet.findFirstOrThrow({where:{employeeId:f.employee.id}});expect(sheet.assignmentId).toBe(f.current.id);expect(await prisma.hrAuditEvent.count({where:{entityId:sheet.id,action:'hr.time.timesheet.created'}})).toBe(1);
 const context={organizationId:f.org.id,actorUserId:f.user.id},input={employeeId:f.employee.id,workRelationshipId:relationship.id,assignmentId:f.current.id,periodStart,periodEnd,entries:[],totalMinutes:60};
 await expect(createDraftTimesheet(context,{...input,periodEnd:new Date(f.current.effectiveTo!.getTime()+86400000)})).rejects.toThrow('within one employment assignment');
 await expect(createDraftTimesheet(context,{...input,totalMinutes:NaN})).rejects.toThrow('must be valid');
 const foreign=await fixture();await expect(createDraftTimesheet(context,{...input,employeeId:foreign.employee.id})).rejects.toThrow();
 expect(await prisma.hrTimesheet.count({where:{employeeId:f.employee.id}})).toBe(1);
});
it('admits an effective preclosed supervisor to the workspace and denies it at the end boundary',async()=>{
 const f=await fixture(),supervisor=await prisma.hrEmployee.findFirstOrThrow({where:{organizationId:f.org.id,employeeNumber:'SUP'}}),user=await prisma.hrUser.create({data:{organizationId:f.org.id,email:`supervisor-${crypto.randomUUID()}@example.test`,status:'ACTIVE'}});
 await prisma.hrEmployee.update({where:{id:supervisor.id},data:{userId:user.id}});await createHrSession(user.id);
 await expect(SupervisorLayout({children:'Synthetic workspace'})).resolves.toBeTruthy();
 await prisma.hrSupervisorAssignment.updateMany({where:{supervisorEmployeeId:supervisor.id},data:{effectiveTo:new Date(Date.now()-1000)}});
 await expect(SupervisorLayout({children:'Synthetic workspace'})).rejects.toThrow('TEST_FORBIDDEN');
});
