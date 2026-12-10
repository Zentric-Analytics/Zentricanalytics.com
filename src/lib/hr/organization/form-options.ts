import type { OrganizationOption } from "@/components/OrganizationRecordForm";

export function organizationOption(record: { id: string; code: string; name: string; effectiveFrom?: Date; effectiveTo?: Date | null }, parent?: string): OrganizationOption {
  return { value: record.id, label: `${record.name} (${record.code})`, parent, effectiveFrom: record.effectiveFrom?.toISOString(), effectiveTo: record.effectiveTo?.toISOString() };
}

export function prerequisite(path: string, label: string) {
  return { href: "/hr/admin/" + path, label };
}
