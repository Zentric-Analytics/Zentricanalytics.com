// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { RecruitmentForm } from '@/components/RecruitmentForm';
import { PortalForm } from '@/app/track/portal/PortalForm';
import { Stage1ApplicationForm } from '@/app/apply/Stage1ApplicationForm';
import { Stage2Form } from '@/app/track/portal/Stage2Form';
import { candidateValidationErrors } from '@/lib/candidate-validation';
import { submitStage1Application } from '@/app/apply/actions';
import { submitStage2 } from '@/app/track/actions';

vi.mock('@/app/apply/actions', () => ({ submitStage1Application: vi.fn() }));
vi.mock('@/app/track/actions', () => ({ submitStage2: vi.fn() }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function field(name: string) {
  return document.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
}

function error(name: string) {
  const control = field(name);
  expect(control.getAttribute('aria-invalid'), name).toBe('true');
  const id = control.getAttribute('aria-describedby')?.split(' ').at(-1);
  const description = document.getElementById(id!);
  expect(description?.textContent, name).toBeTruthy();
  return description!.textContent!;
}

it('opens collapsed sections, scrolls and focuses in form order and leaves optional and inactive controls alone', () => {
  const submit = vi.fn(event => event.preventDefault());
  const { container } = render(<RecruitmentForm onSubmit={submit}>
    <input name="invisible" type="hidden" required />
    <input name="conditional" hidden required />
    <div style={{ display: 'none' }}><input name="other" required /></div>
    <fieldset disabled><input name="inactive" required /></fieldset>
    <details><summary>Details</summary>
      <details><summary>More</summary>
        <label>Name<input name="name" aria-describedby="hint" required minLength={3} /></label>
        <span id="hint">Use your full name.</span>
        <select name="choice" required><option value="">Choose</option><option>Selected</option></select>
      </details>
    </details>
    <label><input type="checkbox" name="confirmation" required />I agree</label>
    <textarea name="notes" maxLength={30} />
    <button>Submit</button>
  </RecruitmentForm>);
  const scroll = vi.fn();
  field('name').scrollIntoView = scroll;
  const button = container.querySelector('button')!;
  fireEvent.click(button);
  expect(submit).not.toHaveBeenCalled();
  expect(container.querySelectorAll('details[open]')).toHaveLength(2);
  expect(document.activeElement).toBe(field('name'));
  expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ block: 'center' }));
  expect(container.querySelectorAll('[aria-invalid=true]')).toHaveLength(3);
  for (const name of ['name', 'choice', 'confirmation']) error(name);
  fireEvent.change(field('choice'), { target: { value: 'Selected' } });
  fireEvent.click(field('confirmation'));
  fireEvent.change(field('name'), { target: { value: ' A ' } });
  expect(error('name')).toContain('3');
  fireEvent.change(field('name'), { target: { value: 'Ada' } });
  expect(field('name').getAttribute('aria-describedby')).toBe('hint');
  expect(container.querySelectorAll('[aria-invalid=true]')).toHaveLength(0);
  fireEvent.click(button);
  expect(submit).toHaveBeenCalledTimes(1);
});

it('Stage 1 highlights all missing fields and keeps the application, selections and declarations while correcting a phone', () => {
  const { container } = render(<Stage1ApplicationForm />);
  fireEvent.change(field('firstName'), { target: { value: 'Ada' } });
  fireEvent.change(field('role'), { target: { value: 'Other' } });
  fireEvent.change(field('phoneNational'), { target: { value: '123456' } });
  fireEvent.click(field('privacyConsent'));
  fireEvent.submit(container.querySelector('form')!);
  expect(submitStage1Application).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(field('lastName'));
  for (const name of ['lastName', 'email', 'phoneNational', 'residentialAddress', 'otherRole', 'message', 'cv', 'signatureConsent']) error(name);
  expect(field('privacyConsent').checked).toBe(true);
  expect(field('role').value).toBe('Other');
  expect(field('firstName').value).toBe('Ada');
  fireEvent.change(field('phoneNational'), { target: { value: '08012345678' } });
  expect(field('phoneNational').getAttribute('aria-invalid')).not.toBe('true');
  fireEvent.change(field('role'), { target: { value: 'Data Analyst' } });
  expect(field('otherRole')).toBeNull();
});

it('Stage 1 keeps nondefault selections and declarations after a rejected upload and clears feedback on replacement', async () => {
  const user = userEvent.setup({ applyAccept: false });
  vi.mocked(submitStage1Application).mockImplementationOnce(async (_, data) => ({
    ok: false, message: 'Please select a valid document and submit again.',
    fieldErrors: { cv: 'The file does not match its extension.' },
    values: Object.fromEntries(Array.from(data, ([name, value]) => [name, String(value)])),
  }));
  const { getByText, queryByText, container } = render(<Stage1ApplicationForm vacancy={{
    title: 'Analyst', vacancyNumber: 'VAC-01', publicSlug: 'analyst', applicationDeadline: null,
  }} />);
  const values = {
    firstName: 'Ada', lastName: 'Test', email: 'ada@example.invalid', residentialAddress: 'Test City',
    phoneCountryIso: 'GB', phoneNational: '7700900123', workMode: 'Hybrid', experienceLevel: 'Experienced',
    employmentType: 'Part-time', skills: 'SQL', message: 'I would like to apply.', signatureName: 'Ada Test',
  };
  for (const [name, value] of Object.entries(values)) fireEvent.change(field(name), { target: { value } });
  const declarations = ['declarationAccuracy', 'signatureConsent', 'privacyConsent'];
  for (const name of declarations) fireEvent.click(field(name));
  await user.upload(field('cv'), new File(['invalid'], 'invalid.pdf', { type: 'application/pdf' }));
  const submit = container.querySelector('button[type=submit]')!;
  fireEvent.click(submit);
  await waitFor(() => expect(getByText(/does not match/)).toBeTruthy());
  await waitFor(() => expect(document.activeElement).toBe(field('cv')));
  expect(submitStage1Application).toHaveBeenCalledOnce();
  expect(error('cv')).toBe('The file does not match its extension. Please reselect your CV/resume before submitting again.');
  expect(field('cv').files).toHaveLength(0);
  for (const [name, value] of Object.entries(values)) expect(field(name).value, name).toBe(value);
  for (const name of declarations) expect(field(name).checked, name).toBe(true);
  fireEvent.click(submit);
  expect(submitStage1Application).toHaveBeenCalledOnce();
  await user.upload(field('cv'), new File(['replacement'], 'new.pdf', { type: 'application/pdf' }));
  expect(field('cv').getAttribute('aria-invalid')).not.toBe('true');
  expect(field('cv').getAttribute('aria-describedby')).toBeNull();
  expect(queryByText(/does not match|reselect/)).toBeNull();
});

it('keeps long published titles out of the hidden free-text role input', () => {
  const title = 'Senior engineering role '.repeat(6);
  const { getByText } = render(<Stage1ApplicationForm vacancy={{
    title, vacancyNumber: 'VAC-2026-000001', publicSlug: 'role', applicationDeadline: null,
  }} />);
  expect(getByText(/Senior engineering role/)).toBeTruthy();
  expect(field('otherRole').value).toBe('VAC-2026-000001');
  expect(candidateValidationErrors('stage1', new FormData(field('otherRole').form!)).otherRole).toBeUndefined();
});

it('Stage 2 validates primary, secondary and combined uploads, with conditional and optional fields', () => {
  const { container } = render(<Stage2Form email="test@example.invalid" />);
  fireEvent.change(field('dateOfBirth'), { target: { value: '2999-12-31' } });
  fireEvent.submit(container.querySelector('form')!);
  expect(document.activeElement).toBe(field('fullLegalName'));
  for (const name of ['dateOfBirth', 'gender', 'primaryIdDocument', 'primaryIdType', 'applicantPhoneNational', 'signatureName']) error(name);
  for (const name of ['secondaryIdType', 'secondaryIdNumber', 'primaryIdIssueDate', 'passportPhoto']) {
    expect(field(name).getAttribute('aria-invalid')).not.toBe('true');
  }
  const upload = (name: string, file: File) => fireEvent.change(field(name), { target: { files: [file] } });
  upload('secondaryIdDocument', new File(['x'], 'bad.txt', { type: 'text/plain' }));
  expect(error('secondaryIdDocument')).toContain('PDF');
  expect(error('secondaryIdNumber')).toContain('number');
  expect(error('secondaryIdType')).toContain('type');
  const pdf = new File([new Uint8Array(13 * 1024 * 1024)], 'test.pdf', { type: 'application/pdf' });
  upload('secondaryIdDocument', pdf);
  upload('primaryIdDocument', pdf);
  for (const name of ['primaryIdDocument', 'secondaryIdDocument']) expect(error(name)).toContain('24 MB');
  fireEvent.change(field('secondaryIdDocument'), { target: { files: [] } });
  expect(field('secondaryIdNumber').getAttribute('aria-invalid')).not.toBe('true');
  expect(field('primaryIdDocument').getAttribute('aria-invalid')).not.toBe('true');
  expect(submitStage2).not.toHaveBeenCalled();
});

it('Stage 2 correction reuse waives only the file requirement and still needs secondary details', () => {
  const data = new FormData();
  data.set('reusePrimaryIdDocument', 'on');
  // Through React server actions, unselected optional file controls can arrive as empty blobs.
  data.set('secondaryIdDocument', new File([], 'blob'));
  data.set('passportPhoto', new File([], 'blob'));
  const optional = candidateValidationErrors('stage2', data);
  expect(optional.secondaryIdType).toBeUndefined();
  expect(optional.secondaryIdNumber).toBeUndefined();
  expect(optional.secondaryIdDocument).toBeUndefined();
  expect(optional.passportPhoto).toBeUndefined();
  data.set('reuseSecondaryIdDocument', 'on');
  const errors = candidateValidationErrors('stage2', data);
  expect(errors.primaryIdDocument).toBeUndefined();
  expect(errors.primaryIdNumber).toBeTruthy();
  expect(errors.secondaryIdNumber).toBeTruthy();
  expect(errors.secondaryIdType).toBeTruthy();
  expect(errors.signatureConsent).toBeTruthy();
});

it('Stage 3 retains typed responses and declarations and focuses a server-side file error', async () => {
  const action = vi.fn(async () => ({ fieldErrors: { assessmentFile: 'Choose a valid assessment file.' } }));
  const { container } = render(<PortalForm stage="stage3" action={action}>
    <input name="availability" required />
    <textarea name="responseMessage" />
    <input type="file" name="assessmentFile" required />
    <input type="checkbox" name="declarationAccuracy" required />
    <button>Submit</button>
  </PortalForm>);
  const button = container.querySelector('button')!;
  fireEvent.click(button);
  for (const name of ['availability', 'assessmentFile', 'declarationAccuracy']) error(name);
  fireEvent.change(field('availability'), { target: { value: 'Wednesday' } });
  fireEvent.click(field('declarationAccuracy'));
  fireEvent.change(field('assessmentFile'), { target: { files: [new File(['invalid'], 'response.pdf')] } });
  fireEvent.click(button);
  await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(error('assessmentFile')).toContain('valid assessment'));
  expect(document.activeElement).toBe(field('assessmentFile'));
  expect(field('availability').value).toBe('Wednesday');
  expect(field('declarationAccuracy').checked).toBe(true);
});

it('Stage 4 keeps the submitted decision and allows a blank optional note', async () => {
  const action = vi.fn(async (_data: FormData) => {});
  const { container } = render(<PortalForm stage="stage4" action={action}>
    <input name="confirmation" type="checkbox" required />
    <textarea name="candidateDecisionNote" />
    <button name="decision" value="decline">Decline</button>
  </PortalForm>);
  const button = container.querySelector('button')!;
  fireEvent.click(button);
  error('confirmation');
  fireEvent.click(field('confirmation'));
  fireEvent.click(button);
  await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
  expect(action.mock.calls[0][0].get('decision')).toBe('decline');
});

it.each([
  ['stage5', 'agreementRead'],
  ['stage6', 'employmentAdministrationConsent'],
  ['stage7', 'systemAccessAcknowledgement'],
] as const)('%s checks declarations and signatures without persisting incomplete entries', (stage, declaration) => {
  const action = vi.fn();
  const { container } = render(<PortalForm stage={stage} action={action}>
    <input name={declaration} type="checkbox" required />
    <input name="signatureName" required defaultValue=" A " />
    <input name="electronicSignatureConsent" type="checkbox" required />
    <button>Submit</button>
  </PortalForm>);
  fireEvent.click(container.querySelector('button')!);
  expect(document.activeElement).toBe(field(declaration));
  for (const name of [declaration, 'signatureName', 'electronicSignatureConsent']) error(name);
  expect(action).not.toHaveBeenCalled();
});

it('rejects malformed dates and links at schema level and allows optional omissions', () => {
  const data = new FormData();
  data.set('portfolioUrl', 'file:///private');
  data.set('signatureConsent', 'on');
  data.set('signatureName', 'Test Candidate');
  expect(candidateValidationErrors('stage1Correction', data).portfolioUrl).toBeTruthy();
  data.set('portfolioUrl', '');
  expect(candidateValidationErrors('stage1Correction', data)).toEqual({});
  data.set('confirmedStartDate', '2026-02-30');
  data.set('dateOfBirth', '2020-13-31');
  data.set('candidateNote', 'x'.repeat(1001));
  expect(candidateValidationErrors('stage6', data).confirmedStartDate).toBeTruthy();
  expect(candidateValidationErrors('stage6', data).dateOfBirth).toBeTruthy();
  expect(candidateValidationErrors('stage7', data).candidateNote).toContain('1000');
});

it('identifies the specific upload that must be selected again if the browser clears it', async () => {
  const action = vi.fn(async () => {
    Object.defineProperty(field('replacementFile'), 'files', { value: [], configurable: true });
    return { fieldErrors: { replacementFile: 'Choose a valid replacement document.' } };
  });
  const { container } = render(<PortalForm action={action}>
    <input type="file" name="replacementFile" required />
    <button>Replace</button>
  </PortalForm>);
  fireEvent.change(field('replacementFile'), { target: { files: [new File(['invalid'], 'test.pdf')] } });
  fireEvent.click(container.querySelector('button')!);
  await waitFor(() => expect(error('replacementFile')).toContain('Select this file again'));
  expect(document.activeElement).toBe(field('replacementFile'));
});
