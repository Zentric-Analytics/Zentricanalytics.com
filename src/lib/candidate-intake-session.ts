import { cookies } from 'next/headers';
import { INTAKE_SESSION_SECONDS } from './hr/recruitment/candidate-intake-identity';
import { permitsSyntheticIntake } from './hr/recruitment/candidate-intake-policy';

const name = 'za_candidate_intake';

export async function candidateIntakeSessionToken() {
  return (await cookies()).get(name)?.value ?? '';
}

export async function setCandidateIntakeSession(token: string) {
  (await cookies()).set(name, token, {
    httpOnly: true, secure: !permitsSyntheticIntake(), sameSite: 'lax',
    path: '/apply', maxAge: INTAKE_SESSION_SECONDS,
  });
}
