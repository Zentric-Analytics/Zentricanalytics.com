import { Prisma } from '@prisma/client';
import { expect, it } from 'vitest';
import { assertPlacementCapacity } from '../src/lib/hr/core/placement-capacity';
const date=(day:number)=>new Date(Date.UTC(2027,0,day)),decimal=(v:number)=>new Prisma.Decimal(v);
const row=(from:number,to:number|null,fte=1)=>({effectiveFrom:date(from),effectiveTo:to===null?null:date(to),fte:decimal(fte)});
it('protects capacity at a later reserved start as well as the new placement start',()=>{
  expect(()=>assertPlacementCapacity({startsAt:date(1),fte:1,headcountLimit:1,fullTimeEquivalent:decimal(1),reservations:[row(15,null)]})).toThrow('capacity');
});
it('does not sum mutually exclusive future occupants into simultaneous headcount',()=>{
  expect(()=>assertPlacementCapacity({startsAt:date(1),fte:1,headcountLimit:2,fullTimeEquivalent:decimal(2),reservations:[row(3,10),row(10,20),row(20,null)]})).not.toThrow();
});
it('uses half-open interval boundaries and exact decimal FTE totals',()=>{
  expect(()=>assertPlacementCapacity({startsAt:date(10),fte:0.7,headcountLimit:3,fullTimeEquivalent:decimal(1),reservations:[row(1,10,1),row(10,null,0.1),row(10,null,0.2)]})).not.toThrow();
});
it('rejects overlapping future reservations exceeding FTE even below headcount',()=>{
  expect(()=>assertPlacementCapacity({startsAt:date(1),fte:0.7,headcountLimit:5,fullTimeEquivalent:decimal(1),reservations:[row(10,20,0.2),row(15,null,0.2)]})).toThrow('capacity');
});
it('respects a finite placement end and exact reuse at the successor boundary',()=>{
  expect(()=>assertPlacementCapacity({startsAt:date(1),endsAt:date(10),fte:1,headcountLimit:1,fullTimeEquivalent:decimal(1),reservations:[row(10,null)]})).not.toThrow();
  expect(()=>assertPlacementCapacity({startsAt:date(1),endsAt:date(10),fte:1,headcountLimit:1,fullTimeEquivalent:decimal(1),reservations:[row(9,null)]})).toThrow('capacity');
});
