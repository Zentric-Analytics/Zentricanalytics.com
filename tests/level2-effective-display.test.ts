import { expect, it } from 'vitest';
import { isAssignmentEffectiveAt, storedUtcDate } from '../src/lib/hr/core/effective-display';
const now=new Date('2026-12-01T12:00Z');
it('selects preclosed current placements rather than future or expired history',()=>{
  const base={status:'ENDED',effectiveFrom:new Date('2026-11-01Z'),effectiveTo:new Date('2026-12-31Z')};
  expect(isAssignmentEffectiveAt(base,now)).toBe(true);
  expect(isAssignmentEffectiveAt({...base,status:'ACTIVE',effectiveFrom:new Date('2026-12-31Z'),effectiveTo:null},now)).toBe(false);
  expect(isAssignmentEffectiveAt({...base,effectiveTo:now},now)).toBe(false);
  expect(isAssignmentEffectiveAt({...base,effectiveTo:null},now)).toBe(false);
});
it('shows the stored date consistently across host timezones without shifting the underlying instant',()=>{
  const before=process.env.TZ,instant=new Date('2026-01-01T00:00:00Z');
  try{for(const tz of ['America/Los_Angeles','Africa/Lagos','Pacific/Auckland']){process.env.TZ=tz;expect(storedUtcDate(instant)).toBe('2026-01-01');expect(instant.toISOString()).toBe('2026-01-01T00:00:00.000Z');}}
  finally{if(before===undefined)delete process.env.TZ;else process.env.TZ=before;}
  expect(storedUtcDate(null)).toBe('—');
});
