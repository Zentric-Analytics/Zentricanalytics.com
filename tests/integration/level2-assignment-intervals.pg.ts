import crypto from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (key: string) => state.cookies.has(key) ? { value: state.cookies.get(key)! } : undefined, set: (key: string, value: string) => state.cookies.set(key, value) }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
import { prisma } from '../../src/lib/prisma';
import { createHrSession } from '../../src/lib/hr/auth/session';
import { sealHrCredential } from '../../src/lib/hr/auth/crypto';
import { createEmployeeAssignmentAction, endEmployeeAssignmentAction } from '../../src/app/hr/admin/assignments/actions';
import { archiveDepartmentAction, archiveTeamAction } from '../../src/app/hr/admin/departments/actions';
import { archivePositionAction } from '../../src/app/hr/admin/positions/actions';
import { changePositionState } from '../../src/lib/hr/organization/position-commands';
import { rehireEmployee } from '../../src/lib/hr/workforce/lifecycle-commands';

const day = 86400000;
beforeEach(async () => {
  state.cookies.clear();const u = new URL(process.env.DATABASE_URL!);
  expect([process.env.APP_ENV,u.hostname,u.port,u.pathname]).toEqual(['test','127.0.0.1','55439','/za_mission_20261130']);
  const [r] = await prisma.$queryRawUnsafe<Array<{directory:string}>>("SELECT current_setting('data_directory') AS directory");
  expect(path.resolve(r.directory)).toBe(path.resolve('../level2/ZA-LEVEL2-PRODUCTION-ACCEPTANCE-AND-RELEASE-READINESS/pg-data'));
});
afterAll(async()=>prisma.$disconnect());
function form(values:Record<string,string>){const f=new FormData();for(const [k,v]of Object.entries(values))f.set(k,v);return f;}
async function fixture(){
  const run=crypto.randomUUID(),org=await prisma.hrOrganization.create({data:{slug:`l2-interval-${run}`,name:'Synthetic interval tenant'}}),role=await prisma.hrRole.create({data:{organizationId:org.id,key:'HR_ADMIN',name:'Synthetic interval authority'}});
  for(const key of ['assignment.create','assignment.end','department.manage','position.manage']){const p=await prisma.hrPermission.create({data:{organizationId:org.id,key}});await prisma.hrRolePermission.create({data:{roleId:role.id,permissionId:p.id}});}
  const user=await prisma.hrUser.create({data:{organizationId:org.id,email:`interval-${run}@example.test`,status:'ACTIVE',mfaEnabled:true,mfaSecretEncrypted:sealHrCredential('JBSWY3DPEHPK3PXP')}});await prisma.hrUserRole.create({data:{userId:user.id,roleId:role.id}});await createHrSession(user.id);
  const departments=await Promise.all(['A','B'].map(code=>prisma.hrDepartment.create({data:{organizationId:org.id,code,name:`Synthetic ${code}`}})));
  const positions=await Promise.all(departments.map((d,i)=>prisma.hrPosition.create({data:{organizationId:org.id,departmentId:d.id,code:`P${i}`,title:`Synthetic position${i}`,lifecycleStatus:'OPEN',headcountLimit:1,fullTimeEquivalent:1}})));
  const employee=await prisma.hrEmployee.create({data:{organizationId:org.id,employeeNumber:'EMP1',legalFirstName:'Synthetic',lastName:'Employee',employmentStatus:'ACTIVE'}});
  const assign=(employeeId:string,index:number,when:Date)=>createEmployeeAssignmentAction(form({employeeId,departmentId:departments[index].id,positionId:positions[index].id,employmentType:'FULL_TIME',fte:'1',effectiveFrom:when.toISOString(),reason:'synthetic:interval-placement'}));
  await assign(employee.id,0,new Date(Date.now()-30*day));
  const old=await prisma.hrEmployeeAssignment.findFirstOrThrow({where:{employeeId:employee.id}}),futureDate=new Date(Date.now()+30*day);
  await assign(employee.id,1,futureDate);
  const future=await prisma.hrEmployeeAssignment.findFirstOrThrow({where:{employeeId:employee.id,id:{not:old.id}}});
  return{org,user,departments,positions,employee,old,future,futureDate,assign};
}
it('keeps present occupancy until a future transfer actually takes effect',async()=>{
  const f=await fixture();
  expect((await prisma.hrPosition.findUniqueOrThrow({where:{id:f.positions[0].id}})).lifecycleStatus).toBe('FILLED');
  expect((await prisma.hrPosition.findUniqueOrThrow({where:{id:f.positions[1].id}})).lifecycleStatus).toBe('OPEN');
  expect((await prisma.hrEmployeeAssignment.findUniqueOrThrow({where:{id:f.old.id}})).effectiveTo?.toISOString()).toBe(f.futureDate.toISOString());
});
it('checks rehire capacity against preclosed future reservations and permits reuse only after their end',async()=>{
 const f=await fixture(),end=new Date(f.futureDate.getTime()+10*day);
 await endEmployeeAssignmentAction(form({id:f.future.id,effectiveTo:end.toISOString(),reason:'synthetic:close-future-reservation'}));
 const employee=await prisma.hrEmployee.create({data:{organizationId:f.org.id,employeeNumber:'REHIRE',legalFirstName:'Synthetic',lastName:'Rehire',employmentStatus:'TERMINATED'}}),person=await prisma.hrPerson.create({data:{organizationId:f.org.id,identityKeyHash:crypto.randomUUID()}});
 const prior=await prisma.hrWorkRelationship.create({data:{organizationId:f.org.id,employeeId:employee.id,personId:person.id,relationshipRef:'SYNTHETIC-ENDED',status:'ENDED',startedAt:new Date('2025-01-01Z'),endedAt:new Date('2026-01-01Z')}});
 const context={organizationId:f.org.id,actorUserId:f.user.id,actorRole:'HR_ADMIN'},input={employeeId:employee.id,priorRelationshipId:prior.id,positionId:f.positions[1].id,employmentType:'FULL_TIME' as const,fte:1,startedAt:new Date(f.futureDate.getTime()+day),reason:'Synthetic governed rehire'};
 await expect(prisma.$transaction(tx=>rehireEmployee(tx,context,input),{isolationLevel:'Serializable'})).rejects.toThrow('capacity');
 expect(await prisma.hrEmployeeAssignment.count({where:{employeeId:employee.id}})).toBe(0);expect(await prisma.hrWorkRelationship.count({where:{employeeId:employee.id}})).toBe(1);
 await prisma.$transaction(tx=>rehireEmployee(tx,context,{...input,startedAt:end}),{isolationLevel:'Serializable'});
 expect(await prisma.hrEmployeeAssignment.count({where:{employeeId:employee.id}})).toBe(1);
 expect(await prisma.hrAuditEvent.count({where:{organizationId:f.org.id,action:'hr.employee.rehired'}})).toBe(1);
});
it('can shorten a still-effective preclosed assignment without changing the scheduled successor',async()=>{
  const f=await fixture(),end=new Date(Date.now()+5*day),input=form({id:f.old.id,effectiveTo:end.toISOString(),reason:'synthetic:early-end'});
  await endEmployeeAssignmentAction(input);
  expect((await prisma.hrEmployeeAssignment.findUniqueOrThrow({where:{id:f.old.id}})).effectiveTo?.toISOString()).toBe(end.toISOString());
  expect((await prisma.hrEmployeeAssignment.findUniqueOrThrow({where:{id:f.future.id}})).effectiveFrom.toISOString()).toBe(f.futureDate.toISOString());
  const audit=await prisma.hrAuditEvent.findMany({where:{entityId:f.old.id,action:'hr.employee.assignment.ended'}});expect(audit).toHaveLength(1);
  expect(audit[0].previousValues).toMatchObject({effectiveTo:f.futureDate.toISOString()});
});
it('rejects closing or archiving an occupied placement after a future transfer is scheduled',async()=>{
  const f=await fixture(),actor={organizationId:f.org.id,actorUserId:f.user.id,actorRole:'HR_ADMIN'};
  await expect(prisma.$transaction(tx=>changePositionState(tx,actor,{positionId:f.positions[0].id,target:'CLOSED',reason:'synthetic:close'}))).rejects.toThrow('active');
  await expect(archiveDepartmentAction(form({id:f.departments[0].id,reason:'synthetic:archive'}))).rejects.toThrow('active');
  await expect(archivePositionAction(form({id:f.positions[0].id,reason:'synthetic:archive'}))).rejects.toThrow('active');
  expect((await prisma.hrDepartment.findUniqueOrThrow({where:{id:f.departments[0].id}})).status).toBe('ACTIVE');
});
it('preserves current team references, makes repeated identical end idempotent and rejects extension or foreign edits',async()=>{
  const f=await fixture(),team=await prisma.hrTeam.create({data:{organizationId:f.org.id,departmentId:f.departments[0].id,code:'TEAM',name:'Synthetic team'}});
  await prisma.hrEmployeeAssignment.update({where:{id:f.old.id},data:{teamId:team.id}});
  await expect(archiveTeamAction(form({id:team.id,reason:'synthetic:archive'}))).rejects.toThrow('active');
  const end=new Date(Date.now()+5*day),input=form({id:f.old.id,effectiveTo:end.toISOString(),reason:'synthetic:end'});
  await endEmployeeAssignmentAction(input);await endEmployeeAssignmentAction(input);
  expect(await prisma.hrAuditEvent.count({where:{entityId:f.old.id,action:'hr.employee.assignment.ended'}})).toBe(1);
  await expect(endEmployeeAssignmentAction(form({id:f.old.id,effectiveTo:f.futureDate.toISOString(),reason:'synthetic:extend'}))).rejects.toThrow('extend');
  await fixture();await expect(endEmployeeAssignmentAction(input)).rejects.toThrow();
  expect((await prisma.hrEmployeeAssignment.findUniqueOrThrow({where:{id:f.old.id}})).effectiveTo?.toISOString()).toBe(end.toISOString());
});
it('allows only one concurrent allocation into a capacity-one position',async()=>{
  const f=await fixture(),position=await prisma.hrPosition.create({data:{organizationId:f.org.id,departmentId:f.departments[0].id,code:'THIRD',title:'Synthetic concurrency position',lifecycleStatus:'OPEN',headcountLimit:1,fullTimeEquivalent:1}});
  f.departments.push(f.departments[0]);f.positions.push(position);
  const people=await Promise.all(['EMP2','EMP3'].map(employeeNumber=>prisma.hrEmployee.create({data:{organizationId:f.org.id,employeeNumber,legalFirstName:'Synthetic',lastName:employeeNumber,employmentStatus:'ACTIVE'}})));
  const start=new Date(),results=await Promise.allSettled(people.map(p=>f.assign(p.id,2,start)));
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect(await prisma.hrEmployeeAssignment.count({where:{positionId:position.id}})).toBe(1);
  expect((await prisma.hrPosition.findUniqueOrThrow({where:{id:position.id}})).lifecycleStatus).toBe('FILLED');
});
it('rolls back the end boundary and position state if its audit fails',async()=>{
  const f=await fixture(),suffix=crypto.randomBytes(5).toString('hex'),fn=`l2_end_audit_${suffix}`,trigger=`l2_end_trigger_${suffix}`;
  await prisma.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."organizationId" = '${f.org.id}' AND NEW.action = 'hr.employee.assignment.ended' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER ${trigger} BEFORE INSERT ON "HrAuditEvent" FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  try{await expect(endEmployeeAssignmentAction(form({id:f.old.id,effectiveTo:new Date().toISOString(),reason:'synthetic:fault'}))).rejects.toThrow();
    expect((await prisma.hrEmployeeAssignment.findUniqueOrThrow({where:{id:f.old.id}})).effectiveTo?.toISOString()).toBe(f.futureDate.toISOString());
    expect((await prisma.hrPosition.findUniqueOrThrow({where:{id:f.positions[0].id}})).lifecycleStatus).toBe('FILLED');
  }finally{await prisma.$executeRawUnsafe(`DROP TRIGGER ${trigger} ON "HrAuditEvent"`);await prisma.$executeRawUnsafe(`DROP FUNCTION ${fn}()`);}
});
it('rejects assigning a second employee into the still-occupied position',async()=>{
  const f=await fixture(),other=await prisma.hrEmployee.create({data:{organizationId:f.org.id,employeeNumber:'EMP2',legalFirstName:'Synthetic',lastName:'Second',employmentStatus:'ACTIVE'}});
  await expect(f.assign(other.id,0,new Date())).rejects.toThrow();
  expect(await prisma.hrEmployeeAssignment.count({where:{employeeId:other.id}})).toBe(0);
});
