import assert from 'node:assert/strict';
import {describe,it} from './offline-test-api.mjs';
import {evaluateRuntimeEmailPolicy as decide,evaluateRecruitmentEmailPolicy as recruitment,inspectStagingEmailConfiguration,evaluateCandidateEmailOtpPolicy as otp,permitsOpenStagingCandidateOtpDelivery as permitsOpenOtp} from '../src/lib/email-runtime-policy.mjs';
const staging={RENDER:'true',IS_PULL_REQUEST:'false',RENDER_SERVICE_ID:'srv-d8s6ovvavr4c73fctksg',RENDER_SERVICE_TYPE:'web',RENDER_GIT_REPO_SLUG:'Zentric-Analytics/Zentricanalytics.com',RENDER_GIT_BRANCH:'dev',APP_ENV:'staging',APPLICATION_BASE_URL:'https://staging.zentricanalytics.com',STAGING_EMAIL_RECIPIENT_ALLOWLIST:'["tester@example.invalid"]'};
const production={...staging,RENDER_SERVICE_ID:'srv-d8s89fbeo5us73e7ljk0',RENDER_GIT_BRANCH:'main',APP_ENV:'production',APPLICATION_BASE_URL:'https://www.zentricanalytics.com'};
describe('server runtime email policy',()=>{
 it('permits only approved staging recipients',()=>{assert.equal(decide(staging,'tester@example.invalid').decision,'ALLOW');assert.equal(decide(staging,'other@example.invalid').decision,'HOLD');});
 it('production permits valid external business recipients independently of staging configuration',()=>assert.equal(decide({...production,STAGING_EMAIL_RECIPIENT_ALLOWLIST:'broken'},'candidate@gmail.com').decision,'ALLOW'));
 for(const key of ['RENDER','IS_PULL_REQUEST','RENDER_SERVICE_ID','RENDER_SERVICE_TYPE','RENDER_GIT_REPO_SLUG','RENDER_GIT_BRANCH','APP_ENV','APPLICATION_BASE_URL'])it('missing '+key+' fails closed',()=>assert.equal(decide({...production,[key]:undefined},'tester@example.invalid').decision,'CONFIGURATION_BLOCKED'));
 for(const [key,value]of [['RENDER_SERVICE_ID','srv-unknown'],['RENDER_SERVICE_TYPE','cron'],['RENDER_GIT_BRANCH','dev'],['APP_ENV','staging'],['IS_PULL_REQUEST','true'],['IS_PULL_REQUEST',''],['APPLICATION_BASE_URL','https://staging.zentricanalytics.com']])it('production conflict '+key+' never becomes staging',()=>assert.equal(decide({...production,[key]:value},'tester@example.invalid').decision,'CONFIGURATION_BLOCKED'));
 it('invalid recipients are not policy holds',()=>assert.equal(decide(staging,'invalid').decision,'INVALID_RECIPIENT'));
 for(const list of ['', '[]','{}','[null]','["invalid"]'])it('unusable staging list '+list+' blocks',()=>assert.equal(decide({...staging,STAGING_EMAIL_RECIPIENT_ALLOWLIST:list},'tester@example.invalid').decision,'CONFIGURATION_BLOCKED'));
 it('local/test never grants provider authority',()=>{for(const NODE_ENV of ['test','development'])assert.equal(decide({NODE_ENV,EMAIL_PROVIDER:'resend'},'tester@example.invalid').decision,'SIMULATED');});
 it('local labels cannot bypass a recognized protected service',()=>assert.equal(decide({NODE_ENV:'test',RENDER_SERVICE_ID:production.RENDER_SERVICE_ID},'tester@example.invalid').decision,'CONFIGURATION_BLOCKED'));
 it('request-like metadata is not used as identity',()=>assert.equal(decide({NODE_ENV:'production',host:production.APPLICATION_BASE_URL},'tester@example.invalid').decision,'CONFIGURATION_BLOCKED'));
 it('does not mutate configuration and returns immutable deterministic decisions',()=>{const env=Object.freeze({...staging});const a=decide(env,'tester@example.invalid');assert.deepEqual(a,decide(env,'tester@example.invalid'));assert.ok(Object.isFrozen(a));});
});

describe('explicitly enabled candidate OTP recipient exception',()=>{
 const open={...staging,EMAIL_PROVIDER:'resend',RESEND_API_KEY:'offline-key',AUTH_SECRET:'offline-test-auth-secret-1234567890',HR_WORKERS_ENABLED:'false',HR_STAGING_RELEASE_PHASE:'shared-default',STAGING_CANDIDATE_EMAIL_OTP_OPEN_RECIPIENTS:'true',STAGING_EMAIL_RECIPIENT_ALLOWLIST:'[]'};
 it('allows fresh candidate OTPs without allowing arbitrary other messages',()=>{
  assert.equal(permitsOpenOtp(open),true);
  assert.equal(otp(open,'candidate@gmail.com').decision,'ALLOW');
  assert.equal(decide(open,'candidate@gmail.com').decision,'CONFIGURATION_BLOCKED');
  assert.equal(decide({...open,STAGING_EMAIL_RECIPIENT_ALLOWLIST:'["tester@example.com"]'},'candidate@gmail.com').decision,'HOLD');
 });
 it('preserves allowlisted behavior when the feature is disabled',()=>{
  const closed={...open,STAGING_CANDIDATE_EMAIL_OTP_OPEN_RECIPIENTS:'false',STAGING_EMAIL_RECIPIENT_ALLOWLIST:'["tester@example.com"]'};
  assert.equal(otp(closed,'tester@example.com').decision,'ALLOW');
  assert.equal(otp(closed,'candidate@gmail.com').decision,'HOLD');
 });
 for(const recipient of ['invalid','test@example.invalid','a@example.com,b@example.com','x\n@example.com'])it('rejects invalid or synthetic recipient '+JSON.stringify(recipient),()=>assert.equal(otp(open,recipient).decision,'INVALID_RECIPIENT'));
 for(const [key,value] of [['APP_ENV','production'],['RENDER_SERVICE_ID','unknown'],['RENDER_SERVICE_TYPE','cron'],['IS_PULL_REQUEST','true'],['RENDER_GIT_BRANCH','main'],['APPLICATION_BASE_URL','https://other.example.com'],['HR_WORKERS_ENABLED','true'],['HR_STAGING_INTAKE_FIXTURE','{}'],['HR_STAGING_RELEASE_PHASE','maintenance'],['EMAIL_PROVIDER','console'],['RESEND_API_KEY',''],['AUTH_SECRET','short']])it('blocks open candidate OTP for '+key,()=>assert.notEqual(otp({...open,[key]:value},'candidate@gmail.com').decision,'ALLOW'));
 it('never authorizes a candidate OTP in production or local runtime through this exception',()=>{
  assert.notEqual(otp({...open,...production},'candidate@gmail.com').decision,'ALLOW');
  assert.notEqual(otp({NODE_ENV:'test',STAGING_CANDIDATE_EMAIL_OTP_OPEN_RECIPIENTS:'true'},'candidate@gmail.com').decision,'ALLOW');
 });
});

describe('scoped staging recruitment delivery', () => {
 const config = {...staging, EMAIL_PROVIDER:'resend', RESEND_API_KEY:'synthetic-key',
  HR_WORKERS_ENABLED:'false', HR_STAGING_RELEASE_PHASE:'shared-default',
  STAGING_RECRUITMENT_EMAIL_ENABLED:'true', STAGING_EMAIL_RECIPIENT_ALLOWLIST:'[]'};
 it('admits a valid applicant without admitting them to general staging email', () => {
  assert.equal(inspectStagingEmailConfiguration(config).mode, 'recruitment-only');
  assert.equal(recruitment(config, 'applicant@gmail.com').decision, 'ALLOW');
  assert.equal(decide(config, 'applicant@gmail.com').decision, 'CONFIGURATION_BLOCKED');
 });
 it('rejects malformed addresses, preview identities, and missing provider credentials', () => {
  assert.equal(recruitment(config, 'applicant@gmail.com,other@gmail.com').decision, 'INVALID_RECIPIENT');
  assert.equal(recruitment(config, 'applicant@example.invalid').decision, 'INVALID_RECIPIENT');
  assert.equal(recruitment({...config, IS_PULL_REQUEST:'true'}, 'applicant@gmail.com').decision, 'CONFIGURATION_BLOCKED');
  assert.equal(recruitment({...config, RESEND_API_KEY:' '}, 'applicant@gmail.com').decision, 'CONFIGURATION_BLOCKED');
 });
 it('keeps production behavior independent of staging flags', () => {
  const env = {...config, ...production, STAGING_EMAIL_RECIPIENT_ALLOWLIST:'bad'};
  assert.deepEqual(recruitment(env, 'applicant@gmail.com'), decide(env, 'applicant@gmail.com'));
 });
});
