type EffectiveRecord = {
  status: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
};

type VacancyPlacement = {
  departmentId: string | null;
  legalEntityId: string | null;
  locationId: string | null;
};

type PositionPlacement = EffectiveRecord & {
  departmentId: string;
  legalEntityId: string | null;
  lifecycleStatus: string;
  department: { organizationId: string; status: string };
};

type PlacementIssue = {
  field: "applicationId" | "positionId" | "legalEntityId" | "departmentId";
  message: string;
};

function effectiveRecordIssue(record: EffectiveRecord, now: Date, subject: string) {
  if (record.status !== "ACTIVE") return `${subject} is inactive (${record.status.toLowerCase()}).`;
  if (record.effectiveFrom > now) return `${subject} is not yet effective (starts ${record.effectiveFrom.toISOString()}).`;
  if (record.effectiveTo && record.effectiveTo <= now) {
    return `${subject} is no longer effective (ended ${record.effectiveTo.toISOString()}).`;
  }
  return null;
}

export function offerWorksiteIssue(
  vacancy: VacancyPlacement | null,
  worksite: (EffectiveRecord & { legalEntityId: string }) | null,
  now: Date,
): PlacementIssue | null {
  if (!vacancy) return { field: "applicationId", message: "Link the application to an advertised vacancy before drafting the offer." };
  if (!vacancy.locationId) return { field: "applicationId", message: "Assign an approved worksite to the vacancy before drafting the offer." };
  if (!worksite) return { field: "legalEntityId", message: "The vacancy's approved worksite could not be found in this organization." };
  const worksiteIssue = effectiveRecordIssue(worksite, now, "The vacancy's approved worksite");
  if (worksiteIssue) return { field: "legalEntityId", message: worksiteIssue };
  if (vacancy.legalEntityId && vacancy.legalEntityId !== worksite.legalEntityId) {
    return { field: "legalEntityId", message: "The vacancy's legal entity does not match the legal entity of its approved worksite." };
  }
  return null;
}

export function offerPositionIssues(input: {
  organizationId: string;
  vacancy: VacancyPlacement;
  worksite: { legalEntityId: string };
  position: PositionPlacement;
  legalEntity: EffectiveRecord | null;
  now: Date;
}): PlacementIssue[] {
  const { organizationId, vacancy, worksite, position, legalEntity, now } = input;
  const issues: PlacementIssue[] = [];
  if (!["OPEN", "PARTIALLY_FILLED"].includes(position.lifecycleStatus)) {
    issues.push({ field: "positionId", message: `The position must be open or partially filled (current lifecycle: ${position.lifecycleStatus.toLowerCase().replaceAll("_", " ")}).` });
  }
  const positionIssue = effectiveRecordIssue(position, now, "The position");
  if (positionIssue) issues.push({ field: "positionId", message: positionIssue });
  if (position.department.organizationId !== organizationId) {
    issues.push({ field: "departmentId", message: "The position's department could not be found in this organization." });
  } else if (position.department.status !== "ACTIVE") {
    issues.push({ field: "departmentId", message: "The position's department is inactive." });
  }
  if (position.departmentId !== vacancy.departmentId) {
    issues.push({ field: "departmentId", message: "The position's department does not match the vacancy's department." });
  }
  if (!position.legalEntityId) {
    issues.push({ field: "legalEntityId", message: "The position has no legal entity assigned." });
  } else {
    if (!legalEntity) {
      issues.push({ field: "legalEntityId", message: "The position's legal entity could not be found in this organization." });
    } else {
      const entityIssue = effectiveRecordIssue(legalEntity, now, "The position's legal entity");
      if (entityIssue) issues.push({ field: "legalEntityId", message: entityIssue });
    }
    if (vacancy.legalEntityId && position.legalEntityId !== vacancy.legalEntityId) {
      issues.push({ field: "legalEntityId", message: "The position's legal entity does not match the vacancy's legal entity." });
    }
    if (position.legalEntityId !== worksite.legalEntityId) {
      issues.push({ field: "legalEntityId", message: "The position's legal entity does not match the approved worksite's legal entity." });
    }
  }
  return issues;
}
